'use client';

import React, { useId, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button } from '@athleta/ui';

export function ExerciseVideoDialog({ exerciseName, videoId, trigger, onClose }: {
  exerciseName: string;
  videoId: string;
  trigger: HTMLButtonElement;
  onClose: () => void;
}): React.JSX.Element {
  const titleId = useId();
  const ref = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [trigger]);

  return createPortal(
    <dialog
      ref={ref}
      className="portal-scope portal-exercise-video"
      aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onClose(); }}
    >
      <div className="portal-exercise-video-header flex min-w-0 items-center justify-between gap-2">
        <h2 id={titleId} className="min-w-0 font-semibold [overflow-wrap:anywhere] sm:text-lg">{exerciseName}</h2>
        <Button type="button" variant="ghost" className="size-11 shrink-0 p-0 focus-visible:ring-0" aria-label="Cerrar reproductor" onClick={onClose} autoFocus>
          <X size={20} aria-hidden="true" />
        </Button>
      </div>
      <div className="portal-exercise-video-player">
        <iframe
          className="aspect-[9/16] rounded-md bg-black"
          src={`https://www.youtube-nocookie.com/embed/${videoId}`}
          title={`Video de YouTube de ${exerciseName}`}
          referrerPolicy="strict-origin-when-cross-origin"
          allowFullScreen
        />
      </div>
      <div className="portal-exercise-video-footer grid gap-2">
        <p className="text-sm text-muted-foreground">Si el video no se reproduce, consultá con tu profesor.</p>
        <Button type="button" variant="secondary" className="min-h-11 focus-visible:ring-0" onClick={onClose}>Cerrar video</Button>
      </div>
    </dialog>,
    document.body,
  );
}
