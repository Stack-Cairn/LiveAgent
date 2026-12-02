// One pending upload in the composer: its card and the image preview it loads. Moved out of
// ChatComposerBar (file-size budget); behavior unchanged.

import { ComposerAttachmentCard } from "@liveagent/ui/components/chat/ComposerAttachmentCard";
import { getUploadedFileTypeIcon } from "@liveagent/ui/components/chat/fileTypeIcons";
import { useEffect, useState } from "react";
import {
  getUploadedImagePreviewCacheKey,
  loadUploadedImagePreview,
  readUploadedImagePreviewCache,
  type UploadedImagePreviewLoader,
} from "../../lib/chat/uploadedImagePreview";
import type { PendingUploadedFile } from "../../lib/chat/uploadTypes";

function useComposerUploadedImagePreview(
  file: PendingUploadedFile,
  workdir: string,
  loader?: UploadedImagePreviewLoader,
) {
  const shouldPreviewImage =
    file.kind === "image" && typeof file.absolutePath === "string" && file.absolutePath.trim();
  const cacheKey = shouldPreviewImage ? getUploadedImagePreviewCacheKey(workdir, file) : "";
  const [imageSrc, setImageSrc] = useState<string | null | undefined>(() => {
    if (!cacheKey) return null;
    return readUploadedImagePreviewCache(workdir, file);
  });

  useEffect(() => {
    if (!cacheKey) {
      setImageSrc(null);
      return;
    }

    const cached = readUploadedImagePreviewCache(workdir, file);
    if (cached !== undefined) {
      setImageSrc(cached);
      return;
    }
    if (!loader) {
      setImageSrc(null);
      return;
    }

    let cancelled = false;
    setImageSrc(undefined);
    void loadUploadedImagePreview({ workspaceRoot: workdir, file, loader }).then((value) => {
      if (!cancelled) setImageSrc(value);
    });
    return () => {
      cancelled = true;
    };
  }, [cacheKey, file, loader, workdir]);

  return {
    imageSrc: imageSrc ?? null,
    isLoading: Boolean(cacheKey && loader) && imageSrc === undefined,
  };
}

export function PendingComposerAttachment(props: {
  file: PendingUploadedFile;
  workdir: string;
  disabled: boolean;
  removeLabel: string;
  previewLabel: string;
  closePreviewLabel: string;
  imagePreviewLoader?: UploadedImagePreviewLoader;
  onRemove: (relativePath: string) => void;
  annotated?: boolean;
  onAnnotate?: (file: PendingUploadedFile, imageSrc: string) => void;
  onRevertAnnotation?: (file: PendingUploadedFile) => void;
}) {
  const {
    file,
    workdir,
    disabled,
    removeLabel,
    previewLabel,
    closePreviewLabel,
    imagePreviewLoader,
    onRemove,
    annotated,
    onAnnotate,
    onRevertAnnotation,
  } = props;
  const { imageSrc, isLoading } = useComposerUploadedImagePreview(
    file,
    workdir,
    imagePreviewLoader,
  );
  const TypeIcon = getUploadedFileTypeIcon(file);

  return (
    <ComposerAttachmentCard
      file={file}
      workspaceRoot={workdir}
      fileName={file.fileName}
      pathTitle={file.relativePath}
      imageSrc={imageSrc}
      isImageLoading={isLoading}
      fallbackIcon={<TypeIcon className="size-4" />}
      disabled={disabled}
      removeLabel={removeLabel}
      previewLabel={previewLabel}
      closePreviewLabel={closePreviewLabel}
      onRemove={() => onRemove(file.relativePath)}
      onAnnotate={
        onAnnotate && imageSrc && file.kind === "image"
          ? () => onAnnotate(file, imageSrc)
          : undefined
      }
      annotated={annotated}
      onRevertAnnotation={onRevertAnnotation ? () => onRevertAnnotation(file) : undefined}
    />
  );
}
