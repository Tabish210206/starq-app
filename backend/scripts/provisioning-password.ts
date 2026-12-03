import { hash } from 'bcryptjs';

export function hashProvisioningPassword(name: string): Promise<string> {
  const value = process.env[name];
  if (!value || value.length < 16 || Buffer.byteLength(value) > 72) {
    throw new Error(`${name} must contain at least 16 characters and at most 72 UTF-8 bytes`);
  }
  return hash(value, 12);
}
