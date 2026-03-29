"use client";

import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";

import type { Toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

interface ToasterProps {
  toasts: Toast[];
  dismiss: (id: number) => void;
}

const iconMap = {
  success: CheckCircle2,
  error: AlertCircle,
  info: Info
};

const styleMap = {
  success:
    "border-success/40 bg-success/10 text-success dark:bg-success/15",
  error:
    "border-danger/40 bg-danger/10 text-danger dark:bg-danger/15",
  info:
    "border-primary/40 bg-primary/10 text-primary dark:bg-primary/15"
};

export function Toaster({ toasts, dismiss }: ToasterProps) {
  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-5 right-5 z-50 flex flex-col gap-2" role="region" aria-label="Notifications" aria-live="polite">
      {toasts.map((toast) => {
        const Icon = iconMap[toast.type];
        return (
          <div
            key={toast.id}
            className={cn(
              "flex w-[320px] items-start gap-3 rounded-xl border px-4 py-3 shadow-soft text-sm font-medium",
              "animate-in fade-in slide-in-from-bottom-2 duration-200",
              styleMap[toast.type]
            )}
            role={toast.type === "error" ? "alert" : "status"}
          >
            <Icon className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="flex-1">{toast.message}</span>
            <button
              onClick={() => dismiss(toast.id)}
              className="ml-1 shrink-0 opacity-60 hover:opacity-100 transition-opacity"
              aria-label="Dismiss"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
