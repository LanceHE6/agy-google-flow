import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/cn";

export const buttonVariants = cva("btn", {
  variants: {
    variant: {
      default: "",
      primary: "btn-primary",
      tinted: "btn-tinted",
      secondary: "btn-secondary",
      ghost: "btn-ghost",
      danger: "btn-danger",
      outline: "btn-outline",
    },
    size: {
      default: "",
      sm: "btn-sm",
      xs: "btn-xs",
      icon: "icon-btn",
    },
    active: {
      true: "active-toggle",
      false: "",
    },
  },
  defaultVariants: {
    variant: "default",
    size: "default",
    active: false,
  },
});

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, active, type = "button", ...props }, ref) => {
    return (
      <button
        ref={ref}
        type={type}
        className={cn(buttonVariants({ variant, size, active }), className)}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";
