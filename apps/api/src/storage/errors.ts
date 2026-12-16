import { AppError } from "../errors.js";

export type StorageErrorCategory =
  | "not-found"
  | "permission"
  | "storage-full"
  | "conflict"
  | "invalid-path"
  | "integrity"
  | "quota-exceeded"
  | "io";

const CATEGORY_STATUS: Record<
  StorageErrorCategory,
  { code: ConstructorParameters<typeof AppError>[0]; status: number; message: string }
> = {
  "not-found": { code: "NOT_FOUND", status: 404, message: "Resource not found" },
  permission: {
    code: "STORAGE_UNAVAILABLE",
    status: 503,
    message: "Storage is temporarily unavailable",
  },
  "storage-full": {
    code: "STORAGE_UNAVAILABLE",
    status: 503,
    message: "Storage capacity is unavailable",
  },
  conflict: { code: "CONFLICT", status: 409, message: "Resource already exists" },
  "invalid-path": {
    code: "VALIDATION_ERROR",
    status: 400,
    message: "Invalid storage path",
  },
  integrity: {
    code: "INTERNAL_ERROR",
    status: 500,
    message: "Stored data failed integrity validation",
  },
  "quota-exceeded": {
    code: "STORAGE_UNAVAILABLE",
    status: 503,
    message: "Storage quota exceeded",
  },
  io: { code: "STORAGE_UNAVAILABLE", status: 503, message: "Storage operation failed" },
};

/** Domain storage error. The underlying system error is preserved as `cause` for server logs only. */
export class StorageError extends AppError {
  constructor(
    public readonly category: StorageErrorCategory,
    message?: string,
    options?: { cause?: unknown },
  ) {
    const spec = CATEGORY_STATUS[category];
    super(spec.code, message ?? spec.message, spec.status);
    this.name = "StorageError";
    if (options?.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export function mapFsError(error: unknown, context = "storage operation"): StorageError {
  if (error instanceof StorageError) return error;
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  switch (code) {
    case "ENOENT":
    case "ENOTDIR":
      return new StorageError("not-found", undefined, { cause: error });
    case "EEXIST":
      return new StorageError("conflict", undefined, { cause: error });
    case "EACCES":
    case "EPERM":
      return new StorageError("permission", undefined, { cause: error });
    case "ENOSPC":
    case "EDQUOT":
      return new StorageError("storage-full", undefined, { cause: error });
    default:
      return new StorageError("io", `Storage ${context} failed`, { cause: error });
  }
}

export const invalidPathError = (message = "Invalid storage path") =>
  new StorageError("invalid-path", message);
export const integrityError = (message = "Stored data failed integrity validation") =>
  new StorageError("integrity", message);
export const storageConflict = (message: string) => new StorageError("conflict", message);
export const storageNotFound = (message = "Resource not found") =>
  new StorageError("not-found", message);
export const quotaExceededError = (message: string) =>
  new StorageError("quota-exceeded", message);
