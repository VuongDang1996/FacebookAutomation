import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { TokenStatus } from "@/types/facebook";

interface TokenHealthIndicatorProps {
  status: TokenStatus;
  text: string;
}

export function TokenHealthIndicator({ status, text }: TokenHealthIndicatorProps) {
  const map = {
    green: {
      label: "Connected",
      icon: CheckCircle2,
      dotClass: "bg-success",
      badge: "success" as const
    },
    red: {
      label: "Re-authenticate",
      icon: XCircle,
      dotClass: "bg-danger",
      badge: "danger" as const
    },
    unknown: {
      label: "Not checked",
      icon: AlertTriangle,
      dotClass: "bg-warn",
      badge: "outline" as const
    }
  };

  const current = map[status];
  const Icon = current.icon;

  return (
    <div className="flex items-center gap-3 rounded-lg border border-border bg-card p-3">
      <span className={cn("h-3 w-3 rounded-full", current.dotClass)} />
      <div className="flex-1">
        <div className="flex items-center gap-2">
          <Icon className="h-4 w-4" />
          <Badge variant={current.badge}>{current.label}</Badge>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">{text}</p>
      </div>
    </div>
  );
}
