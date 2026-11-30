import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export function normalizeKey(value, service = 'DeepSeek') {
  if (typeof value !== 'string') throw new Error(`请输入 ${service} API Key。`);
  const key = value.trim();
  if (!key || key.length > 512 || !/^[\x21-\x7e]+$/.test(key)) throw new Error(`请输入有效的 ${service} API Key。`);
  return key;
}

export function credentialFile(path, storage, service) {
  async function save(key) {
    if (!(await storage.isAsyncEncryptionAvailable())) throw new Error('系统的密钥存储当前不可用。');
    const encrypted = await storage.encryptStringAsync(normalizeKey(key, service));
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.tmp`;
    try {
      await writeFile(temporary, encrypted, { mode: 0o600 });
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  return {
    async load() {
      let encrypted;
      try {
        encrypted = await readFile(path);
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
      const { result, shouldReEncrypt } = await storage.decryptStringAsync(encrypted);
      if (shouldReEncrypt) await save(result);
      return normalizeKey(result, service);
    },
    save,
    remove: () => rm(path, { force: true }),
  };
}
