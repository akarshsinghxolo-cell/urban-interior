"use client";

import { ClipboardPenLine } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";

export function WorkRegisterModule() {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);

  const fitFrameToRegister = useCallback(() => {
    const frame = frameRef.current;
    const register = frame?.contentDocument?.getElementById("work-register-complete");
    if (!frame || !register) return;

    const contentHeight = Math.ceil(register.getBoundingClientRect().height);
    frame.style.height = `${Math.max(320, contentHeight)}px`;
  }, []);

  const handleFrameLoad = useCallback(() => {
    resizeObserverRef.current?.disconnect();
    fitFrameToRegister();

    const register = frameRef.current?.contentDocument?.getElementById("work-register-complete");
    if (!register) return;

    const observer = new ResizeObserver(fitFrameToRegister);
    observer.observe(register);
    resizeObserverRef.current = observer;
  }, [fitFrameToRegister]);

  useEffect(() => () => resizeObserverRef.current?.disconnect(), []);

  return (
    <section className="overflow-hidden rounded-[var(--panel-radius)] border border-border bg-card shadow-card">
      <header className="flex items-center gap-3 border-b border-border px-4 py-3 sm:px-5">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
          <ClipboardPenLine className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h1 className="text-base font-bold text-foreground">Work Register</h1>
          <p className="text-xs text-muted-foreground">Track client work, updates, attachments and reminders inside Urban Castle.</p>
        </div>
      </header>
      <iframe
        ref={frameRef}
        title="Work Register"
        src="/Task?embedded=1"
        className="block min-h-[320px] w-full border-0 bg-transparent"
        allow="camera; microphone"
        scrolling="no"
        onLoad={handleFrameLoad}
      />
    </section>
  );
}
