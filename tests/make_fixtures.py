# -*- coding: utf-8 -*-
"""生成合成的加密样本（NCM / KGM / VPR / KWM / 假 KGG），用于验证 JS 解密核心。
加密侧用 Python cryptography 独立实现，和 JS 侧没有共享代码，能真正比对算法。
"""
import base64
import hashlib
import json
import os
import random
import struct
import sys
import wave
import io

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives import padding as sym_padding

SCORE_KEY = bytes([0x68, 0x7a, 0x48, 0x52, 0x41, 0x6d, 0x73, 0x6f,
                   0x35, 0x6b, 0x49, 0x6e, 0x62, 0x61, 0x78, 0x57])
META_KEY = bytes([0x23, 0x31, 0x34, 0x6c, 0x6a, 0x6b, 0x5f, 0x21,
                  0x5c, 0x5d, 0x26, 0x30, 0x55, 0x3c, 0x27, 0x28])

KGM_MAGIC = bytes([0x7c, 0xd5, 0x32, 0xeb, 0x86, 0x02, 0x7f, 0x4b,
                   0xa8, 0xaf, 0xa6, 0x8e, 0x0f, 0xff, 0x99, 0x14])
VPR_MAGIC = bytes([0x05, 0x28, 0xbc, 0x96, 0xe9, 0xe4, 0x5a, 0x43,
                   0x91, 0xaa, 0xbd, 0xd0, 0x7a, 0xf5, 0x36, 0x31])
KWM_PREDEF = b"MoOtOiTvINGwd2E6n0E1i7L5t2IoOoNk"


def aes_ecb_encrypt(key: bytes, data: bytes) -> bytes:
    padder = sym_padding.PKCS7(128).padder()
    padded = padder.update(data) + padder.finalize()
    enc = Cipher(algorithms.AES(key), modes.ECB()).encryptor()
    return enc.update(padded) + enc.finalize()


def ncm_mask(key: bytes) -> bytes:
    box = list(range(256))
    j = 0
    for i in range(256):
        j = (box[i] + j + key[i % len(key)]) & 0xff
        box[i], box[j] = box[j], box[i]
    out = bytearray(256)
    for i in range(256):
        idx = (i + 1) & 0xff
        si = box[idx]
        sj = box[(idx + si) & 0xff]
        out[i] = box[(si + sj) & 0xff]
    return bytes(out)


def build_ncm(payload: bytes, title, artist, album, cover: bytes | None):
    key_plain = b"neteasecloudmusic" + os.urandom(128)
    key_cipher = bytes(b ^ 0x64 for b in aes_ecb_encrypt(SCORE_KEY, key_plain))
    mask = ncm_mask(key_plain[17:])

    meta_json = json.dumps({
        "musicName": title,
        "artist": [[artist, 1]],
        "album": album,
        "format": "mp3",
    }, ensure_ascii=False).encode("utf-8")
    meta_plain = b"music:" + meta_json
    meta_cipher = aes_ecb_encrypt(META_KEY, meta_plain)
    meta_block = b"163 key(Don't modify):" + base64.b64encode(meta_cipher)
    meta_block = bytes(b ^ 0x63 for b in meta_block)

    enc_audio = bytes(b ^ mask[i & 0xff] for i, b in enumerate(payload))

    out = bytearray()
    out += b"CTENFDAM" + b"\x00\x00"
    out += struct.pack("<I", len(key_cipher)) + key_cipher
    out += struct.pack("<I", len(meta_block)) + meta_block
    out += b"\x00\x00\x00\x00" + b"\x01"  # CRC32(4) + 版本(1)
    if cover:
        out += struct.pack("<I", len(cover)) + struct.pack("<I", len(cover)) + cover
    else:
        out += struct.pack("<I", 0) + struct.pack("<I", 0)
    out += enc_audio
    return bytes(out)


def kugou_md5(b: bytes) -> bytes:
    d = hashlib.md5(b).digest()
    ret = bytearray(16)
    for i in range(0, 16, 2):
        ret[i] = d[14 - i]
        ret[i + 1] = d[15 - i]
    return bytes(ret)


def collapse(i: int) -> int:
    return (i ^ (i >> 8) ^ (i >> 16) ^ (i >> 24)) & 0xff


def build_kgm(payload: bytes, magic: bytes = KGM_MAGIC, offset: int = 0x100,
              version: int = 3, slot: int = 1):
    crypto_key = os.urandom(16)
    slot_box = kugou_md5(bytes([0x6c, 0x2c, 0x2f, 0x27]))
    file_box = kugou_md5(crypto_key) + b"\x6b"

    enc = bytearray(payload)
    for i in range(len(enc)):
        b = enc[i]
        b ^= collapse(i)
        b ^= slot_box[i % 16]
        b = (b ^ (b << 4)) & 0xff
        b ^= file_box[i % 17]
        enc[i] = b

    header = bytearray(magic)
    header += struct.pack("<I", offset)
    header += struct.pack("<I", version)
    header += struct.pack("<I", slot)
    header += b"\x00" * 16
    header += crypto_key
    assert len(header) == 0x3c
    header += b"\x00" * (offset - len(header))
    return bytes(header) + bytes(enc)


def build_kwm(payload: bytes):
    key = os.urandom(8)
    key_int = int.from_bytes(key, "little")
    raw = str(key_int)
    if len(raw) >= 32:
        padded = raw[:32]
    else:
        padded = "".join(raw[i % len(raw)] for i in range(32))
    mask = bytes(KWM_PREDEF[i] ^ ord(padded[i]) for i in range(32))

    enc = bytes(b ^ mask[i & 31] for i, b in enumerate(payload))
    header = bytearray(0x400)
    header[0:16] = b"yeelion-kuwo-tme"
    header[0x18:0x20] = key
    header[0x30:0x38] = b"320mp3\x00\x00"
    return bytes(header) + enc


def make_wav(seconds=0.4, freq=440, rate=44100) -> bytes:
    """生成一段真实可解码的 WAV（正弦波），用于浏览器端转码测试"""
    import math
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        frames = bytearray()
        for i in range(int(rate * seconds)):
            v = int(12000 * math.sin(2 * math.pi * freq * i / rate))
            frames += struct.pack("<h", v)
        w.writeframes(bytes(frames))
    return buf.getvalue()


def main(out_dir: str):
    os.makedirs(out_dir, exist_ok=True)
    random.seed(42)
    manifest = []

    # 1) NCM（含元数据 + 封面，内有假 MP3 数据）
    payload_mp3 = b"ID3\x04\x00\x00\x00\x00\x00\x00" + os.urandom(4096)
    cover = b"\xff\xd8\xff\xe0" + os.urandom(300)
    data = build_ncm(payload_mp3, "晴天", "测试歌手", "测试专辑", cover)
    open(os.path.join(out_dir, "a_mp3_with_cover.ncm"), "wb").write(data)
    open(os.path.join(out_dir, "a_mp3_with_cover.expected.bin"), "wb").write(payload_mp3)
    open(os.path.join(out_dir, "a_mp3_with_cover.expected_cover.bin"), "wb").write(cover)
    manifest.append({
        "file": "a_mp3_with_cover.ncm", "expected": "a_mp3_with_cover.expected.bin",
        "type": "ncm", "ext": "mp3", "title": "晴天", "artist": "测试歌手", "album": "测试专辑",
        "cover": "a_mp3_with_cover.expected_cover.bin",
    })

    # 2) NCM（无封面，内有真实 WAV 音频，用于转码测试）
    payload_wav = make_wav()
    data = build_ncm(payload_wav, "录音机测试", "音匣", "测试", None)
    open(os.path.join(out_dir, "b_wav_no_cover.ncm"), "wb").write(data)
    open(os.path.join(out_dir, "b_wav_no_cover.expected.bin"), "wb").write(payload_wav)
    manifest.append({
        "file": "b_wav_no_cover.ncm", "expected": "b_wav_no_cover.expected.bin",
        "type": "ncm", "ext": "wav", "title": "录音机测试", "artist": "音匣", "album": "测试",
    })

    # 3) KGM（FLAC 内容）
    payload_flac = b"fLaC" + os.urandom(8192)
    data = build_kgm(payload_flac)
    open(os.path.join(out_dir, "c_flac.kgm"), "wb").write(data)
    open(os.path.join(out_dir, "c_flac.expected.bin"), "wb").write(payload_flac)
    manifest.append({"file": "c_flac.kgm", "expected": "c_flac.expected.bin", "type": "kgm", "ext": "flac"})

    # 4) KGMA 且复合后缀 (.kgm.flac)
    payload_flac2 = b"fLaC" + os.urandom(4096)
    data = build_kgm(payload_flac2)
    open(os.path.join(out_dir, "d_compound.kgm.flac"), "wb").write(data)
    open(os.path.join(out_dir, "d_compound.expected.bin"), "wb").write(payload_flac2)
    manifest.append({"file": "d_compound.kgm.flac", "expected": "d_compound.expected.bin", "type": "kgm", "ext": "flac"})

    # 5) VPR
    payload_ogg = b"OggS" + os.urandom(2048)
    data = build_kgm(payload_ogg, magic=VPR_MAGIC)
    open(os.path.join(out_dir, "e_ring.vpr"), "wb").write(data)
    open(os.path.join(out_dir, "e_ring.expected.bin"), "wb").write(payload_ogg)
    manifest.append({"file": "e_ring.vpr", "expected": "e_ring.expected.bin", "type": "vpr", "ext": "ogg"})

    # 6) KWM
    payload_kwm = b"ID3\x03\x00\x00\x00\x00\x00\x00" + os.urandom(3000)
    data = build_kwm(payload_kwm)
    open(os.path.join(out_dir, "f_kuwo.kwm"), "wb").write(data)
    open(os.path.join(out_dir, "f_kuwo.expected.bin"), "wb").write(payload_kwm)
    manifest.append({"file": "f_kuwo.kwm", "expected": "f_kuwo.expected.bin", "type": "kwm", "ext": "mp3"})

    # 7) 假 KGG（v5）→ 应该报 “需要密钥库”
    data = build_kgm(b"fLaC" + b"\x00" * 64, version=5)
    open(os.path.join(out_dir, "g_new.kgg"), "wb").write(data)
    manifest.append({"file": "g_new.kgg", "errorCode": "KGG_NEEDS_DB"})

    # 8) 乱码文件 → 应该报错
    open(os.path.join(out_dir, "h_random.bin"), "wb").write(b"not a music file at all" * 10)
    manifest.append({"file": "h_random.bin", "errorCode": "DECRYPT_ERROR"})

    json.dump(manifest, open(os.path.join(out_dir, "manifest.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)
    print("fixtures written to", out_dir)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "tests/tmp")