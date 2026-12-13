import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface SecretStore {
  backend: 'keychain' | 'vault';
  set(ref: string, value: string): void;
  get(ref: string): string | null;
  delete(ref: string): void;
  has(ref: string): boolean;
}

const KEYCHAIN_SERVICE = 'com.weagent.secrets';

interface VaultEntry {
  iv: string;
  tag: string;
  data: string;
}

type VaultFile = Record<string, VaultEntry>;

class EncryptedVaultSecretStore implements SecretStore {
  readonly backend = 'vault' as const;
  private readonly vaultPath: string;
  private readonly keyPath: string;

  constructor(dataDir: string) {
    this.vaultPath = path.join(dataDir, 'secrets.vault.json');
    this.keyPath = path.join(dataDir, '.vault.key');
  }

  private getOrCreateMasterKey(): Buffer {
    if (fs.existsSync(this.keyPath)) {
      const hex = fs.readFileSync(this.keyPath, 'utf8').trim();
      const buf = Buffer.from(hex, 'hex');
      if (buf.length === 32) return buf;
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(this.keyPath, key.toString('hex'), { mode: 0o600 });
    return key;
  }

  private readVault(): VaultFile {
    if (!fs.existsSync(this.vaultPath)) return {};
    try {
      const raw = fs.readFileSync(this.vaultPath, 'utf8');
      return JSON.parse(raw) as VaultFile;
    } catch {
      return {};
    }
  }

  private writeVault(vault: VaultFile): void {
    fs.writeFileSync(this.vaultPath, JSON.stringify(vault, null, 2), {
      mode: 0o600,
    });
  }

  set(ref: string, value: string): void {
    const key = this.getOrCreateMasterKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([
      cipher.update(value, 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();

    const vault = this.readVault();
    vault[ref] = {
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: encrypted.toString('base64'),
    };
    this.writeVault(vault);
  }

  get(ref: string): string | null {
    const vault = this.readVault();
    const entry = vault[ref];
    if (!entry) return null;
    try {
      const key = this.getOrCreateMasterKey();
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(entry.iv, 'base64'),
      );
      decipher.setAuthTag(Buffer.from(entry.tag, 'base64'));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(entry.data, 'base64')),
        decipher.final(),
      ]);
      return decrypted.toString('utf8');
    } catch {
      return null;
    }
  }

  delete(ref: string): void {
    const vault = this.readVault();
    if (ref in vault) {
      delete vault[ref];
      this.writeVault(vault);
    }
  }

  has(ref: string): boolean {
    const vault = this.readVault();
    return ref in vault;
  }
}

class MacKeychainSecretStore implements SecretStore {
  readonly backend = 'keychain' as const;
  private readonly fallback: EncryptedVaultSecretStore;

  constructor(dataDir: string) {
    this.fallback = new EncryptedVaultSecretStore(dataDir);
  }

  set(ref: string, value: string): void {
    try {
      execFileSync(
        'security',
        [
          'add-generic-password',
          '-U',
          '-s',
          KEYCHAIN_SERVICE,
          '-a',
          ref,
          '-w',
          value,
        ],
        { stdio: 'pipe' },
      );
    } catch {
      this.fallback.set(ref, value);
    }
  }

  get(ref: string): string | null {
    try {
      const out = execFileSync(
        'security',
        ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', ref, '-w'],
        { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
      );
      return out.replace(/\r?\n$/, '');
    } catch {
      return this.fallback.get(ref);
    }
  }

  delete(ref: string): void {
    try {
      execFileSync(
        'security',
        ['delete-generic-password', '-s', KEYCHAIN_SERVICE, '-a', ref],
        { stdio: 'pipe' },
      );
    } catch {
      // ignore if absent
    }
    this.fallback.delete(ref);
  }

  has(ref: string): boolean {
    return this.get(ref) !== null;
  }
}

export function createSecretStore(dataDir: string): SecretStore {
  const forceVault =
    process.env.WEAGENT_SECRET_BACKEND === 'vault' ||
    Boolean(process.env.WEAGENT_DATA_DIR);
  if (process.platform === 'darwin' && !forceVault) {
    return new MacKeychainSecretStore(dataDir);
  }
  return new EncryptedVaultSecretStore(dataDir);
}
