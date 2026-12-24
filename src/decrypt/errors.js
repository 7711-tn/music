// 一直出现的通用错误类型
export class DecryptError extends Error {
  constructor(message, code = 'DECRYPT_ERROR') {
    super(message);
    this.name = 'DecryptError';
    this.code = code;
  }
}