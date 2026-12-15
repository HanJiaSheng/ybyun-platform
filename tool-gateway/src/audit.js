import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

export async function appendAuditLog(path, record) {
  const entry = {
    at: new Date().toISOString(),
    ...record,
  };
  try {
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, `${JSON.stringify(entry)}\n`, 'utf8');
  } catch (error) {
    console.warn('audit log write failed:', error.message);
  }
}
