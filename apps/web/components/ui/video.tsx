'use client';

import React from 'react';
import { cn } from '@/lib/cn';

/**
 * 移动端适配的 <video> 封装 —— 统一处理 iOS Safari / 安卓 Chrome / 微信·QQ(X5 内核) 的播放差异。
 *
 * 为什么需要它(裸 <video> 在移动端的坑):
 *   1. **iOS Safari 全屏劫持**: 不加 `playsInline` 时, 一点播放就强制全屏, 弹窗/网格里体验崩坏。
 *   2. **自动播放被拦**: iOS / 安卓 Chrome 只允许"静音"视频自动播放, 否则首帧都不动。
 *   3. **微信/QQ 内置浏览器(X5 内核)**: 需要 `x5-playsinline` / `webkit-playsinline` 才能内联播放,
 *      否则会被 X5 接管成它自己的全屏播放器(国内用户占比高, 必须覆盖)。
 *   4. **移动流量**: `preload="metadata"` 只拉首帧+时长, 不在列表里偷偷下整段视频。
 */

// 非标准但广泛需要的内联播放属性 —— React 会原样透传到 DOM。
// playsInline 走标准 React prop; 这里补旧版 iOS(≤9) 和 X5 的 kebab 形式。
const INLINE_ATTRS = {
  'webkit-playsinline': 'true',
  'x5-playsinline': 'true',
} as Record<string, string>;

type BaseProps = {
  src: string;
  className?: string;
  /** 首帧占位图(可选) —— 给了的话移动端首屏更稳, 不会黑屏 */
  poster?: string;
};

/**
 * 静音循环预览 —— 缩略图 / 网格卡片用。
 * 静音 + 自动播放 + 内联, 在所有移动端都会"动起来"且不全屏。
 */
export function VideoPreview({ src, className, poster }: BaseProps) {
  return (
    <video
      src={src}
      poster={poster}
      className={cn('w-full h-full object-cover', className)}
      muted
      loop
      autoPlay
      playsInline
      preload="metadata"
      disablePictureInPicture
      controls={false}
      tabIndex={-1}
      {...INLINE_ATTRS}
    />
  );
}

/**
 * 完整播放器 —— 弹窗 / 聊天附件用。带控制条, 不自动播放, 但仍内联(iOS 不全屏劫持)。
 */
export function VideoPlayer({ src, className, poster }: BaseProps) {
  return (
    <video
      src={src}
      poster={poster}
      className={className}
      controls
      playsInline
      preload="metadata"
      {...INLINE_ATTRS}
    />
  );
}
