/**
 * The pictures of 3D models, as the frames ask for them (PROTOCOL.md "3D models", "Pictures"): `model.picture.put`
 * keeps one a client drew, under the `.glb`'s save time, when the file still has the size the client drew;
 * `model.picture` reads one; `pictured` tells every connection one came. Only a folder the daemon serves a canvas of
 * (a listed, kept or remembered group's shared folder) is read.
 */
import { EventEmitter } from "node:events";
import { posix } from "node:path";
import type { Session } from "@grenade/protocol";
import { allowedCanvasCwd } from "../canvas/canvasAccess.js";
import { modelFilesOf } from "../publish/publishModel.js";
import { modelGroupFolderOf } from "./modelFolder.js";
import type { ModelPictureStore } from "./modelPictures.js";

export class ModelError extends Error {}

export interface ModelAddress {
  cwd: string;
  group: string;
  model: number;
}

export interface ModelPictureReply extends ModelAddress {
  saved: string;
  mime: string;
  width: number;
  height: number;
  data: Buffer;
}

export class ModelService extends EventEmitter<{ pictured: [ModelAddress & { saved: string }] }> {
  constructor(
    private readonly sessions: () => Session[],
    private readonly store: ModelPictureStore,
    private readonly home: string,
  ) {
    super();
    this.setMaxListeners(0);
  }

  /** The model's folder, for an address the daemon serves. */
  folderOf(a: ModelAddress): { cwd: string; folder: string } {
    const cwd = allowedCanvasCwd(a.cwd, this.sessions(), this.home);
    if (!cwd) throw new ModelError(`No session works in ${a.cwd}, so it has no model to show.`);
    return { cwd, folder: posix.join(modelGroupFolderOf(cwd, a.group), `model-${a.model}`) };
  }

  async put(a: ModelAddress, bytes: number, width: number, height: number, data: Buffer): Promise<void> {
    const { cwd, folder } = this.folderOf(a);
    const files = await modelFilesOf(folder);
    if (!files) throw new ModelError("That folder holds no model.");
    if (files.glb.bytes !== bytes) throw new ModelError("The model was saved again since that picture was drawn.");
    if (!(await this.store.put(folder, files.glb.mtimeMs, width, height, data))) throw new ModelError("That is not a picture the daemon keeps.");
    this.emit("pictured", { cwd, group: a.group, model: a.model, saved: new Date(files.glb.mtimeMs).toISOString() });
  }

  async picture(a: ModelAddress, saved?: string): Promise<ModelPictureReply | null> {
    const { cwd, folder } = this.folderOf(a);
    const picture = await this.store.read(folder, saved === undefined ? undefined : Date.parse(saved));
    return picture ? { cwd, group: a.group, model: a.model, saved: new Date(picture.savedMs).toISOString(), mime: picture.mime, width: picture.width, height: picture.height, data: picture.data } : null;
  }
}
