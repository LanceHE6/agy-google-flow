import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/cn";

export const badgeVariants = cva("badge", {
  variants: {
    variant: {
      default: "badge-muted",
      accent: "badge-accent",
      success: "badge-ok",
      warn: "badge-warn",
      danger: "badge-err",
      credits:
        "bg-[var(--credits-bg)] text-[var(--credits-fg)] border border-[var(--credits-border)] tabular-nums",
      outline: "bg-transparent text-[var(--fg-2)] border border-[var(--border)]",
      overlay: "overlay-pill",
    },
  },
  defaultVariants: {
    variant: "default",
  },
});

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(
  ({ className, variant, ...props }, ref) => {
    return (
      <span
        ref={ref}
        className={cn(badgeVariants({ variant }), className)}
        {...props}
      />
    );
  }
);
Badge.displayName = "Badge";
