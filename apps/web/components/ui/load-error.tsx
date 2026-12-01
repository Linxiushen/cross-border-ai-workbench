'use client';

import { Button, Card } from '@/components/ui/primitives';

export function LoadError({ title, message, onRetry }: { title: string; message: string; onRetry: () => void }) {
  return (
    <Card role="alert" className="p-5">
      <h2 className="text-sm font-semibold text-ink-800">{title}</h2>
      <p className="mt-2 break-words text-xs leading-6 text-ink-500">{message}</p>
      <Button type="button" variant="secondary" size="sm" onClick={onRetry} className="mt-4">重试</Button>
    </Card>
  );
}
