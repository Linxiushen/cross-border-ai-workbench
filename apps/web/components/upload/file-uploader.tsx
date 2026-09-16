'use client';

import { useCallback, useRef, useState } from 'react';
import { uploadFile } from '@/lib/api';

export interface UploadedFile {
  assetId: string;
  cdnUrl: string;
  mimeType: string;
  name: string;
}

interface Props {
  onUploaded: (file: UploadedFile) => void;
  accept?: string;
  maxSizeMB?: number;
  disabled?: boolean;
}

export function FileUploader({ onUploaded, accept = 'image/*,video/mp4', maxSizeMB = 50, disabled }: Props) {
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFiles = useCallback(
    async (files: FileList | null) => {
      if (!files || files.length === 0) return;
      const f = files[0];
      if (f.size > maxSizeMB * 1024 * 1024) {
        setProgress(`文件超过 ${maxSizeMB}MB 限制`);
        return;
      }
      try {
        setUploading(true);
        setProgress('请求签名...');
        const t0 = Date.now();
        setProgress('上传中...');
        const result = await uploadFile(f);
        setProgress(`✓ 已上传 (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
        onUploaded({ ...result, name: f.name });
        setTimeout(() => setProgress(null), 1500);
      } catch (e: any) {
        setProgress(`✗ ${e.message}`);
      } finally {
        setUploading(false);
      }
    },
    [maxSizeMB, onUploaded],
  );

  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (!disabled) handleFiles(e.dataTransfer.files);
      }}
      onClick={() => !disabled && inputRef.current?.click()}
      className={`relative border-2 border-dashed rounded-xl px-6 py-8 text-center cursor-pointer transition
        ${dragOver ? 'border-claude-500 bg-claude-50' : 'border-cream-400 bg-cream-50/50 hover:border-claude-400 hover:bg-cream-50'}
        ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
    >
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="hidden"
        onChange={(e) => handleFiles(e.target.files)}
        disabled={disabled || uploading}
      />
      <div className="text-ink-500 text-sm">
        {uploading ? (
          <div>
            <div className="font-medium text-ink-700">{progress ?? '上传中...'}</div>
          </div>
        ) : progress ? (
          <div className="text-claude-600 font-medium">{progress}</div>
        ) : (
          <>
            <div className="font-medium text-ink-700">拖拽图片到此处，或点击选择文件</div>
            <div className="text-xs text-ink-400 mt-1">JPG / PNG / WEBP / MP4 · 最大 {maxSizeMB}MB</div>
          </>
        )}
      </div>
    </div>
  );
}
