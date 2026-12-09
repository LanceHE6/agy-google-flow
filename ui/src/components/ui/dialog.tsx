import * as React from "react";
import { motion } from "motion/react";
import { cn } from "../../lib/cn";

export interface DialogProps {
  open: boolean;
  onClose?: () => void;
  backdropId?: string;
  modalId?: string;
  zIndex?: number;
  topLayer?: boolean;
  backdropClassName?: string;
  className?: string;
  ariaLabel?: string;
  closeOnBackdropClick?: boolean;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  restoreFocus?: boolean;
  backdropAttributes?: Record<string, string | undefined>;
  children: React.ReactNode;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function restoreFocusEl(el: HTMLElement | null): void {
  if (el && typeof el.focus === "function" && document.contains(el)) {
    try {
      el.focus();
    } catch {
      // ignore focus restoration failures
    }
  }
}

export const Dialog: React.FC<DialogProps> = ({
  open,
  onClose,
  backdropId,
  modalId,
  zIndex,
  topLayer = false,
  backdropClassName,
  className,
  ariaLabel,
  closeOnBackdropClick = true,
  initialFocusRef,
  restoreFocus = true,
  backdropAttributes,
  children,
}) => {
  const dialogRef = React.useRef<HTMLElement | null>(null);
  const returnFocusRef = React.useRef<HTMLElement | null>(null);
  const wasOpenRef = React.useRef(false);

  React.useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      returnFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;

      if (initialFocusRef?.current) {
        initialFocusRef.current.focus();
      } else if (dialogRef.current && !dialogRef.current.contains(document.activeElement)) {
        const focusable = dialogRef.current.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
        if (focusable) {
          focusable.focus();
        } else {
          dialogRef.current.focus();
        }
      }
    } else if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      const prev = returnFocusRef.current;
      returnFocusRef.current = null;
      if (restoreFocus) {
        restoreFocusEl(prev);
      }
    }
  }, [open, initialFocusRef, restoreFocus]);

  React.useEffect(() => {
    return () => {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        const prev = returnFocusRef.current;
        returnFocusRef.current = null;
        if (restoreFocus) {
          restoreFocusEl(prev);
        }
      }
    };
  }, [restoreFocus]);

  // Trap Tab / Shift+Tab inside modal per WAI-ARIA APG & ui-ux-pro-max dialog-focus rule
  const handleKeyDown = React.useCallback((e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Tab" || !dialogRef.current) return;
    const focusables = Array.from(
      dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
    ).filter((el) => el.offsetParent !== null || el.getClientRects().length > 0);
    if (focusables.length === 0) {
      e.preventDefault();
      dialogRef.current.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || !dialogRef.current.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last || !dialogRef.current.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  }, []);

  // Synchronous unmount on close — no AnimatePresence exit delay
  if (!open) {
    return null;
  }

  return (
    <div
      id={backdropId}
      className={cn(
        "modal-backdrop",
        topLayer && "modal-layer-top",
        backdropClassName
      )}
      style={zIndex !== undefined ? { zIndex } : undefined}
      onClick={(e) => {
        if (closeOnBackdropClick && e.target === e.currentTarget) {
          onClose?.();
        }
      }}
      {...backdropAttributes}
    >
      <motion.section
        ref={dialogRef}
        id={modalId}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        initial={{ opacity: 0, y: 6, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.16, ease: "easeOut" }}
        className={cn("modal-dialog", className)}
      >
        {children}
      </motion.section>
    </div>
  );
};
