import { MediaStorageError, openStoredMedia, removeStoredMedia, validMediaKey } from "./media-storage";
import type { ObjectMediaStore } from "./object-media-store";

// A backend is selected only from persisted server-side metadata, never from
// request headers or by probing both stores. Null represents legacy local.
export type MediaBackend = "LOCAL" | "S3";
export function resolveMediaBackend(value:unknown):MediaBackend{
  if(value===null||value==="LOCAL")return "LOCAL";
  if(value==="S3")return "S3";
  throw new MediaStorageError("MEDIA_BACKEND_UNSUPPORTED",503);
}
type ReadOptions={key:string;backend:unknown;size:number|null;rangeHeader:string|null;signal?:AbortSignal;root?:string;remote?:Pick<ObjectMediaStore,"open">};
export async function openMediaByBackend(options:ReadOptions){
  if(!validMediaKey(options.key))throw new MediaStorageError("INVALID_MEDIA_KEY",400);
  const backend=resolveMediaBackend(options.backend);
  if(backend==="LOCAL")return openStoredMedia(options.key,options.rangeHeader,options.root);
  // No production remote client is configured in this release.
  if(!options.remote)throw new MediaStorageError("OBJECT_STORAGE_NOT_ACTIVATED",503);
  if(typeof options.size!=="number")throw new MediaStorageError("MEDIA_MANIFEST_INCOMPLETE",409);
  return options.remote.open(options.key,options.rangeHeader,options.size,options.signal);
}
// Existing authorized local purge, with no fallback or remote deletion.
// The queue retains the backend until successful completion. A future remote
// implementation must prove provider-specific physical erasure, not a delete marker.
export async function deleteMediaByBackend(root:string,key:string,backend:unknown){
  if(!validMediaKey(key))throw new MediaStorageError("INVALID_MEDIA_KEY",400);
  if(resolveMediaBackend(backend)!=="LOCAL")throw new MediaStorageError("REMOTE_PURGE_NOT_ACTIVATED",503);
  await removeStoredMedia(root,key);
}
