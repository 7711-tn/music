# -*- coding: utf-8 -*-
"""生成 KGM v5 (.kgg) + KGMusicV3.db 的合成测试样本（用于验证音匣的「导入酷狗密钥库」）。

.db 的加密侧在这里用 Python (cryptography) 独立实现，和 JS 侧没有共享代码；
音频密文 / 明文直接用 unlock-music CLI 的官方测试向量（tests/qmc/mflac0_rc4_*）。
"""
import base64
import hashlib
import json
import os
import random
import sqlite3
import struct
import sys

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

HERE = os.path.dirname(os.path.abspath(__file__))
QMC = os.path.join(HERE, "qmc")
OUT = os.path.join(HERE, "tmp")

PAGE_SIZE = 0x400
SQLITE_HEADER = b"SQLite format 3\x00"
MASTER_KEY = bytes([
    0x1D, 0x61, 0x31, 0x45, 0xB2, 0x47, 0xBF, 0x7F, 0x3D, 0x18, 0x96, 0x72, 0x14, 0x4F, 0xE4, 0xBF,
    0x00, 0x00, 0x00, 0x00,
    0x73, 0x41, 0x6C, 0x54,
])
KGM_MAGIC = bytes([
    0x7C, 0xD5, 0x32, 0xEB, 0x86, 0x02, 0x7F, 0x4B,
    0xA8, 0xAF, 0xA6, 0x8E, 0x0F, 0xFF, 0x99, 0x14,
])



def write_varint(n):
    """protobuf 风格的 varint（MMKV 用的就是它）"""
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            break
    return bytes(out)


def make_kugou_mmkv(entries):
    """模拟安卓酷狗的 mggkey_multi_process（MMKV 文件）。

    布局（和 um-react 的 MMKVParser / Aaron-gx 的实现一致）：
      4 字节 LE 的 payload 长度 + 一个前置 varint，然后每条：
      [varint 32][audioHash 32 字节][varint 容器长][varint ekey 长][ekey]
    """
    body = bytearray()
    body += write_varint(0)  # 前置字典长度（值本身无所谓）
    for h, ek in entries:
        body += write_varint(len(h)) + h.encode("ascii")
        inner = write_varint(len(ek)) + ek.encode("ascii")
        body += write_varint(len(inner)) + inner
    return struct.pack("<I", len(body)) + bytes(body)


def next_page_iv(seed):
    left = (seed * 0x9EF4) & 0xFFFFFFFF
    right = ((seed // 0xCE26) * 0x7FFFFF07) & 0xFFFFFFFF
    value = (left - right) & 0xFFFFFFFF
    if value & 0x80000000 == 0:
        return value
    return (value + 0x7FFFFF07) & 0xFFFFFFFF


def page_key(seed):
    mk = bytearray(MASTER_KEY)
    struct.pack_into("<I", mk, 0x10, seed)
    return hashlib.md5(mk).digest()


def page_iv(seed):
    iv = bytearray()
    s = seed + 1
    for _ in range(4):
        s = next_page_iv(s)
        iv += struct.pack("<I", s)
    return hashlib.md5(bytes(iv)).digest()


def cbc_encrypt(key, iv, data):
    assert len(data) % 16 == 0
    enc = Cipher(algorithms.AES(key), modes.CBC(iv)).encryptor()
    return enc.update(data) + enc.finalize()


def cbc_decrypt(key, iv, data):
    dec = Cipher(algorithms.AES(key), modes.CBC(iv)).decryptor()
    return dec.update(data) + dec.finalize()


def encrypt_pc_database(plain: bytes) -> bytes:
    """把明文 SQLite（1024 页大小）加密成酷狗 KGMusicV3.db 的样子。"""
    assert plain[:16] == SQLITE_HEADER
    assert len(plain) % PAGE_SIZE == 0
    n_pages = len(plain) // PAGE_SIZE
    out = bytearray()

    # 首页：反向套解密逻辑
    p1 = plain[:PAGE_SIZE]
    d = p1[0x10:]  # 1008 字节
    input_prime = cbc_encrypt(page_key(1), page_iv(1), d)
    c1 = bytearray(PAGE_SIZE)
    c1[0:8] = bytes(random.getrandbits(8) for _ in range(8))  # 任意（解密时会被 SQLite 头盖掉）
    c1[0x08:0x10] = input_prime[0:8]
    c1[0x10:0x18] = d[0:8]
    c1[0x18:0x20] = input_prime[8:16]
    c1[0x20:PAGE_SIZE] = input_prime[16:]
    out += c1

    for no in range(2, n_pages + 1):
        pg = plain[(no - 1) * PAGE_SIZE: no * PAGE_SIZE]
        out += cbc_encrypt(page_key(no), page_iv(no), pg)

    return bytes(out)


def build_sqlite(rows, dl_rows=None, out_name="KGMusicV3_plain.db"):
    """rows → ShareFileItems；dl_rows → DownloadItem（EnHash, EnKey, SongName）"""
    path = os.path.join(OUT, out_name)
    if os.path.exists(path):
        os.remove(path)
    con = sqlite3.connect(path)
    con.execute("PRAGMA page_size = 1024")
    con.execute("CREATE TABLE ShareFileItems (EncryptionKeyId TEXT, EncryptionKey TEXT, FileName TEXT, FileSize INTEGER)")
    con.execute("CREATE TABLE OtherStuff (id INTEGER, note TEXT)")
    if dl_rows is not None:
        con.execute("CREATE TABLE DownloadItem (EnHash TEXT, EnKey TEXT, SongName TEXT)")
        for r in dl_rows:
            con.execute("INSERT INTO DownloadItem VALUES (?, ?, ?)", r)
    for i in range(60):
        con.execute("INSERT INTO OtherStuff VALUES (?, ?)", (i, "decoy " * 20))
    for r in rows:
        con.execute("INSERT INTO ShareFileItems VALUES (?, ?, ?, ?)", r)
    con.commit()
    con.execute("VACUUM")
    con.commit()
    con.close()
    with open(path, "rb") as f:
        return path, f.read()


def make_kgg(audio_hash: str, audio_cipher: bytes, audio_offset: int = None) -> bytes:
    hdr = bytearray()
    hdr += KGM_MAGIC
    hdr += struct.pack("<I", 0)  # AudioOffset 占位
    hdr += struct.pack("<I", 5)  # CryptoVersion = 5
    hdr += struct.pack("<I", 1)  # CryptoSlot
    hdr += bytes(random.getrandbits(8) for _ in range(0x10))  # testData
    hdr += bytes(random.getrandbits(8) for _ in range(0x10))  # cryptoKey
    hdr += b"\x00" * 8
    hb = audio_hash.encode("utf-8")
    hdr += struct.pack("<I", len(hb))
    hdr += hb
    if audio_offset is None:
        audio_offset = len(hdr)
    if audio_offset > len(hdr):
        hdr += b"\x00" * (audio_offset - len(hdr))
    struct.pack_into("<I", hdr, 0x10, audio_offset)
    return bytes(hdr) + audio_cipher


def main():
    os.makedirs(OUT, exist_ok=True)

    with open(os.path.join(QMC, "mflac0_rc4_key_raw.bin"), "rb") as f:
        ekey_raw = f.read()  # base64 文本（QQ 音乐那套 ekey 格式）
    with open(os.path.join(QMC, "mflac0_rc4_raw.bin"), "rb") as f:
        audio_cipher = f.read()
    with open(os.path.join(QMC, "mflac0_rc4_target.bin"), "rb") as f:
        audio_plain = f.read()

    audio_hash = "6F3A1C99D2B08E4F5A6C7D8E9F001122"
    ekey_text = ekey_raw.decode("utf-8").strip()

    # 真库里的 EncryptionKeyId 一般是大写十六进制；另外混几条干扰行
    rows = [
        (audio_hash, ekey_text, "测试歌曲.kgg", 66000),
        ("DEADBEEF000000000000000000000001", "bm90LWEtcmVhbC1rZXk=", "别的歌.kgg", 12345),
        ("deafface000000000000000000000002", "", "没有密钥.kgg", 1),
    ]
    _path, plain_db = build_sqlite(rows)
    enc_db = encrypt_pc_database(plain_db)

    with open(os.path.join(OUT, "KGMusicV3.db"), "wb") as f:
        f.write(enc_db)
    with open(os.path.join(OUT, "KGMusicV3_plain.expected.db"), "wb") as f:
        f.write(plain_db)

    # 第二个库：ShareFileItems 的 EncryptionKey 被清空，密钥只在 DownloadItem.EnKey 里
    # （真实酷狗会这样：定期把密钥回写到 DownloadItem）
    dl_rows = [
        (audio_hash, ekey_text, "测试歌曲"),
        ("0" * 32, "cjAweC16ZXJvLWhhc2gta2V5", "占位行应跳过"),
        ("DEADBEEF000000000000000000000001", "", "没有密钥"),
    ]
    _p2, plain_dl = build_sqlite([], dl_rows=dl_rows, out_name="KGMusicV3_dl_plain.db")
    with open(os.path.join(OUT, "KGMusicV3_dl.db"), "wb") as f:
        f.write(encrypt_pc_database(plain_dl))
    with open(os.path.join(OUT, "KGMusicV3_dl_plain.expected.db"), "wb") as f:
        f.write(plain_dl)

    # 第三个库：两张已知表都空，密钥被放在另一张「别人没见过」的表里（模拟新版酷狗换表）
    _p3, plain_alt = build_sqlite([], dl_rows=[("DEADBEEF000000000000000000000001", "", "空")],
                                  out_name="KGMusicV3_alt_plain.db")
    con = sqlite3.connect(os.path.join(OUT, "KGMusicV3_alt_plain.db"))
    con.execute("CREATE TABLE EncryptCache (SongKey TEXT, EncKey TEXT, Extra TEXT)")
    con.execute("INSERT INTO EncryptCache VALUES (?, ?, ?)",
                (audio_hash, ekey_text, "this-table-name-is-not-known"))
    con.commit()
    con.execute("VACUUM")
    con.commit()
    con.close()
    with open(os.path.join(OUT, "KGMusicV3_alt_plain.db"), "rb") as f:
        plain_alt = f.read()
    with open(os.path.join(OUT, "KGMusicV3_alt.db"), "wb") as f:
        f.write(encrypt_pc_database(plain_alt))

    # 第四个库：所有表都没有任何密钥（模拟「库里根本没密钥」）
    _p4, plain_empty = build_sqlite([], dl_rows=[("DEADBEEF000000000000000000000009", "", "空")],
                                    out_name="KGMusicV3_empty_plain.db")
    with open(os.path.join(OUT, "KGMusicV3_empty.db"), "wb") as f:
        f.write(encrypt_pc_database(plain_empty))

    # 第五个库：表名按账号分表（ShareFileItems_1134550567 之类），且 ekey 是 hex 编码
    _p5, _ = build_sqlite([], dl_rows=[("DEADBEEF000000000000000000000001", "", "空")],
                          out_name="KGMusicV3_suffix_plain.db")
    con = sqlite3.connect(os.path.join(OUT, "KGMusicV3_suffix_plain.db"))
    con.execute("CREATE TABLE ShareFileItems_1134550567 (EncryptionKeyId TEXT, EncryptionKey TEXT)")
    con.execute("INSERT INTO ShareFileItems_1134550567 VALUES (?, ?)", (audio_hash, ekey_text))
    con.commit()
    con.execute("VACUUM")
    con.commit()
    con.close()
    with open(os.path.join(OUT, "KGMusicV3_suffix_plain.db"), "rb") as f:
        plain_suffix = f.read()
    with open(os.path.join(OUT, "KGMusicV3_suffix.db"), "wb") as f:
        f.write(encrypt_pc_database(plain_suffix))

    # 第六个库：ekey 存成 hex 文本（不是 base64）
    ekey_hex = base64.b64decode(ekey_text).hex()
    _p6, plain_hex = build_sqlite([(audio_hash, ekey_hex, "测试歌曲.kgg", 66000)],
                                  out_name="KGMusicV3_hex_plain.db")
    with open(os.path.join(OUT, "KGMusicV3_hex.db"), "wb") as f:
        f.write(encrypt_pc_database(plain_hex))

    # 第七个库：有 ekey，但 EncryptionKeyId 与文件头的 AudioHash 对不上（换过账号 / id 写法不同）
    _p7, plain_nohash = build_sqlite([
        ("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", ekey_text, "测试歌曲.kgg", 66000),
    ], out_name="KGMusicV3_nohash_plain.db")
    with open(os.path.join(OUT, "KGMusicV3_nohash.db"), "wb") as f:
        f.write(encrypt_pc_database(plain_nohash))

    # 安卓酷狗的 MMKV 密钥文件（root 才能从手机 private 目录拷出来的那个）
    mmkv = make_kugou_mmkv([(audio_hash, ekey_text)])
    with open(os.path.join(OUT, "mggkey_multi_process"), "wb") as f:
        f.write(mmkv)

    kgg = make_kgg(audio_hash, audio_cipher)
    with open(os.path.join(OUT, "kgg_v5_test.kgg"), "wb") as f:
        f.write(kgg)
    with open(os.path.join(OUT, "kgg_v5_test.expected.bin"), "wb") as f:
        f.write(audio_plain)

    # 哈希带尾随 NUL / 大写的 kgg（真实文件里偶尔会这样）
    kgg_junk = make_kgg(audio_hash + "\x00", audio_cipher)
    with open(os.path.join(OUT, "kgg_v5_junkhash.kgg"), "wb") as f:
        f.write(kgg_junk)

    # 再做一个「哈希在库里查不到」的 kgg
    kgg_missing = make_kgg("00000000000000000000000000000000", audio_cipher)
    with open(os.path.join(OUT, "kgg_v5_missing.kgg"), "wb") as f:
        f.write(kgg_missing)

    meta = {
        "audioHash": audio_hash,
        "dbPlainSize": len(plain_db),
        "dbEncSize": len(enc_db),
        "kggSize": len(kgg),
        "audioSize": len(audio_cipher),
    }
    with open(os.path.join(OUT, "kgg_manifest.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)
    print("kgg fixtures:", meta)


if __name__ == "__main__":
    main()