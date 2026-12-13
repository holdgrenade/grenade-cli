/**
 * The pictures of 3D models the daemon keeps (PROTOCOL.md "3D models", "Pictures"): a client that can draw a model
 * hands one over after each save, and it is kept under the `.glb`'s save time, the newest `MODEL3D_PICTURES_KEEP` of
 * a model, in `<GRENADE_HOME>/models/<a hash of the model's folder>/<save time in ms>-<width>x<height>.<jpg|png>`,
 * mode 0600. Nothing is written in the project's folder.
 */
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MODEL3D_PICTURES_KEEP, MODEL3D_PICTURE_MAX_BYTES, MODEL3D_PICTURE_MAX_SIDE } from "@grenade/protocol";

export interface ModelPicture {
  savedMs: number;
  mime: string;
  width: number;
  height: number;
  data: Buffer;
}

/** `image/jpeg` or `image/png` by the file's first bytes (pure); null for anything else. */
export function pictureMimeOf(data: Buffer): "image/jpeg" | "image/png" | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data.length >= 8 && data.readUInt32BE(0) === 0x89504e47 && data.readUInt32BE(4) === 0x0d0a1a0a) return "image/png";
  return null;
}

/** A kept picture's file name (pure), and what one says. */
export function pictureFileName(savedMs: number, width: number, height: number, mime: string): string {
  return `${Math.round(savedMs)}-${width}x${height}.${mime === "image/png" ? "png" : "jpg"}`;
}
export function pictureFileParts(name: string): { savedMs: number; width: number; height: number; mime: string } | null {
  const m = /^(\d{1,16})-(\d{1,5})x(\d{1,5})\.(jpg|png)$/.exec(name);
  return m ? { savedMs: Number(m[1]), width: Number(m[2]), height: Number(m[3]), mime: m[4] === "png" ? "image/png" : "image/jpeg" } : null;
}

export class ModelPictureStore {
  constructor(private readonly dir: string) {}

  private folderOf(modelFolder: string): string {
    return join(this.dir, createHash("sha256").update(modelFolder).digest("hex").slice(0, 32));
  }

  /** Keeps a picture of the save at `savedMs`. False for one that is not a picture, too large, or wider than allowed. */
  async put(modelFolder: string, savedMs: number, width: number, height: number, data: Buffer): Promise<boolean> {
    const mime = pictureMimeOf(data);
    if (!mime || data.length > MODEL3D_PICTURE_MAX_BYTES || width > MODEL3D_PICTURE_MAX_SIDE || height > MODEL3D_PICTURE_MAX_SIDE) return false;
    const folder = this.folderOf(modelFolder);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await chmod(this.dir, 0o700).catch(() => {});
    const kept = await this.list(folder);
    const name = pictureFileName(savedMs, width, height, mime);
    const temp = join(folder, `.${name}.${process.pid}.tmp`);
    await writeFile(temp, data, { mode: 0o600 });
    await rename(temp, join(folder, name));
    const same = kept.filter((k) => k.savedMs === Math.round(savedMs) && k.name !== name);
    const rest = [...kept.filter((k) => k.savedMs !== Math.round(savedMs) && k.name !== name)].sort((a, b) => b.savedMs - a.savedMs);
    for (const old of [...same, ...rest.slice(MODEL3D_PICTURES_KEEP - 1)]) await unlink(join(folder, old.name)).catch(() => {});
    return true;
  }

  /** The picture of the save at `savedMs`, or without it the newest; null when none is kept. */
  async read(modelFolder: string, savedMs?: number): Promise<ModelPicture | null> {
    const folder = this.folderOf(modelFolder);
    const kept = await this.list(folder);
    const pick = savedMs === undefined ? kept.sort((a, b) => b.savedMs - a.savedMs)[0] : kept.find((k) => k.savedMs === Math.round(savedMs));
    if (!pick) return null;
    const data = await readFile(join(folder, pick.name)).catch(() => null);
    return data ? { savedMs: pick.savedMs, mime: pick.mime, width: pick.width, height: pick.height, data } : null;
  }

  /** Whether a picture of that save is kept. */
  async has(modelFolder: string, savedMs: number): Promise<boolean> {
    return (await this.list(this.folderOf(modelFolder))).some((k) => k.savedMs === Math.round(savedMs));
  }

  private async list(folder: string): Promise<{ name: string; savedMs: number; width: number; height: number; mime: string }[]> {
    const names = await readdir(folder).catch(() => [] as string[]);
    return names.flatMap((name) => {
      const parts = pictureFileParts(name);
      return parts ? [{ name, ...parts }] : [];
    });
  }
}
