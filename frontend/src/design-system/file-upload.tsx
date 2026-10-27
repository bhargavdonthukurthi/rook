import {
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import { FileText, Upload, X } from "lucide-react";
import { IconButton } from "./controls";
import { cn } from "./utils";
import { formatFileSize } from "../domain/number-format";

export type FileRejection = {
  file: File;
  reason: "type" | "size" | "count";
  message: string;
};

export type FileValidationRules = {
  /** Same syntax as the `accept` attribute: ".pdf", "image/*", "application/pdf". */
  accept?: string;
  maxSizeBytes?: number;
};

function acceptTokens(accept: string | undefined): string[] {
  return (accept ?? "")
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
}

function typeAllowed(file: File, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const name = file.name.toLowerCase();
  const mime = file.type.toLowerCase();
  return tokens.some((token) => {
    if (token.startsWith(".")) return name.endsWith(token);
    if (token.endsWith("/*")) return mime.startsWith(token.slice(0, -1));
    return mime === token;
  });
}

/** Pure type/size validation shared by the dropzone and any caller that receives files elsewhere. */
export function validateFiles(
  files: readonly File[],
  { accept, maxSizeBytes }: FileValidationRules,
): { accepted: File[]; rejected: FileRejection[] } {
  const tokens = acceptTokens(accept);
  const accepted: File[] = [];
  const rejected: FileRejection[] = [];
  for (const file of files) {
    if (!typeAllowed(file, tokens)) {
      rejected.push({
        file,
        reason: "type",
        message: `${file.name}: this file type is not allowed. Accepted: ${tokens.join(", ")}.`,
      });
    } else if (maxSizeBytes !== undefined && file.size > maxSizeBytes) {
      rejected.push({
        file,
        reason: "size",
        message: `${file.name}: ${formatFileSize(file.size)} is larger than the ${formatFileSize(maxSizeBytes)} limit.`,
      });
    } else accepted.push(file);
  }
  return { accepted, rejected };
}

const sameFile = (a: File, b: File) =>
  a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

export type FileUploadProps = {
  /** Visible title; also names the file input for assistive technology. */
  label: string;
  value: readonly File[];
  onChange: (files: File[]) => void;
  accept?: string;
  maxSizeBytes?: number;
  multiple?: boolean;
  disabled?: boolean;
  /** External (e.g. form or server) error text. Validation errors are generated here. */
  error?: string;
  hint?: string;
  /** Upload progress 0-100 supplied by the caller; omit or null when not uploading. */
  progress?: number | null;
  /** Called with files that failed type/size validation (or exceeded a single-file slot). */
  onReject?: (rejections: FileRejection[]) => void;
  id?: string;
  name?: string;
  className?: string;
};

/**
 * Dropzone plus "Choose file" button. It selects and validates files only; uploading is the caller's job.
 * The real file input is visually hidden but focusable, so it is the keyboard and screen-reader control.
 */
export function FileUpload({
  label,
  value,
  onChange,
  accept,
  maxSizeBytes,
  multiple = false,
  disabled = false,
  error,
  hint,
  progress,
  onReject,
  id: explicitId,
  name,
  className,
}: FileUploadProps) {
  const generatedId = useId();
  const id = explicitId ?? generatedId;
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [rejections, setRejections] = useState<FileRejection[]>([]);

  const tokens = acceptTokens(accept);
  const hintText = [
    hint,
    tokens.length > 0 ? `Accepted: ${tokens.join(", ")}.` : undefined,
    maxSizeBytes !== undefined
      ? `Maximum ${formatFileSize(maxSizeBytes)}${multiple ? " per file" : ""}.`
      : undefined,
  ]
    .filter(Boolean)
    .join(" ");
  const errors = [
    ...(error ? [error] : []),
    ...rejections.map((rejection) => rejection.message),
  ];
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy =
    [hintText && hintId, errors.length > 0 && errorId]
      .filter(Boolean)
      .join(" ") || undefined;
  const progressValue =
    progress === null || progress === undefined || !Number.isFinite(progress)
      ? null
      : Math.min(100, Math.max(0, Math.round(progress)));

  const receive = (incoming: readonly File[]) => {
    if (disabled || incoming.length === 0) return;
    const { accepted, rejected } = validateFiles(incoming, {
      accept,
      maxSizeBytes,
    });
    const nextRejected = [...rejected];
    let next: File[];
    if (multiple) {
      next = [...value];
      for (const file of accepted)
        if (!next.some((existing) => sameFile(existing, file))) next.push(file);
    } else {
      const [first, ...extra] = accepted;
      next = first ? [first] : [...value];
      for (const file of extra)
        nextRejected.push({
          file,
          reason: "count",
          message: `${file.name}: only one file can be selected.`,
        });
    }
    setRejections(nextRejected);
    if (nextRejected.length > 0) onReject?.(nextRejected);
    if (accepted.length > 0) onChange(next);
  };

  const handleInput = (event: ChangeEvent<HTMLInputElement>) => {
    receive(Array.from(event.target.files ?? []));
    // Allow choosing the same file again after removing it.
    event.target.value = "";
  };
  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    receive(Array.from(event.dataTransfer.files));
  };
  const remove = (file: File) => {
    setRejections([]);
    onChange(value.filter((existing) => existing !== file));
    inputRef.current?.focus();
  };

  return (
    <div
      className={cn("file-upload", className)}
      data-invalid={errors.length > 0 || undefined}
      data-disabled={disabled || undefined}
    >
      <div
        className="file-upload-zone"
        data-dragging={dragging || undefined}
        onDragEnter={(event) => {
          event.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            setDragging(false);
        }}
        onDrop={handleDrop}
      >
        <Upload className="file-upload-icon" aria-hidden="true" />
        <p className="file-upload-title">{label}</p>
        <p className="file-upload-prompt">
          {dragging
            ? "Drop to add"
            : multiple
              ? "Drag files here or"
              : "Drag a file here or"}
        </p>
        <input
          ref={inputRef}
          id={id}
          name={name}
          type="file"
          className="file-upload-input"
          accept={accept}
          multiple={multiple}
          disabled={disabled}
          aria-describedby={describedBy}
          aria-invalid={errors.length > 0 ? true : undefined}
          onChange={handleInput}
        />
        <label
          htmlFor={id}
          className="button button-secondary control-md file-upload-trigger"
        >
          {multiple ? "Choose files" : "Choose file"}
          <span className="sr-only"> for {label}</span>
        </label>
      </div>
      {hintText && (
        <p id={hintId} className="field-hint">
          {hintText}
        </p>
      )}
      {errors.length > 0 && (
        <ul id={errorId} className="file-upload-errors" role="alert">
          {errors.map((message) => (
            <li key={message} className="field-error">
              {message}
            </li>
          ))}
        </ul>
      )}
      {progressValue !== null && (
        <div className="file-upload-progress">
          <div
            className="file-upload-progress-track"
            role="progressbar"
            aria-label={`Upload progress for ${label}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressValue}
          >
            <div
              className="file-upload-progress-bar"
              style={{ width: `${progressValue}%` }}
            />
          </div>
          <span className="field-hint">{progressValue}%</span>
        </div>
      )}
      {value.length > 0 && (
        <ul
          className="file-upload-list"
          aria-label={`Selected files for ${label}`}
        >
          {value.map((file) => (
            <li
              key={`${file.name}-${file.size}-${file.lastModified}`}
              className="file-upload-item"
            >
              <FileText aria-hidden="true" />
              <span className="file-upload-name">{file.name}</span>
              <span className="file-upload-size">
                {formatFileSize(file.size)}
              </span>
              <IconButton
                variant="ghost"
                label={`Remove ${file.name}`}
                disabled={disabled}
                onClick={() => remove(file)}
              >
                <X aria-hidden="true" />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
