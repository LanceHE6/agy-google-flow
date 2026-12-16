import * as React from "react";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "../../lib/cn";

export interface ThemedSelectOption {
  value: string;
  label: string;
  group?: string;
}

export interface ThemedSelectProps {
  id?: string;
  value: string;
  options: ThemedSelectOption[];
  ariaLabel: string;
  placeholder?: string;
  size?: "sm" | "xs";
  direction?: "down" | "up";
  disabled?: boolean;
  className?: string;
  menuClassName?: string;
  onChange: (value: string) => void;
}

export const ThemedSelect: React.FC<ThemedSelectProps> = ({
  id,
  value,
  options,
  ariaLabel,
  placeholder = "",
  size = "xs",
  direction = "down",
  disabled = false,
  className,
  menuClassName,
  onChange,
}) => {
  const [open, setOpen] = React.useState(false);
  const wrapRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const activeOption = options.find((opt) => opt.value === value);
  const displayLabel = activeOption?.label || placeholder || value;

  // Group options preserving insertion order
  const sections = React.useMemo(() => {
    const out: Array<{ group: string; items: ThemedSelectOption[] }> = [];
    const byGroup = new Map<string, ThemedSelectOption[]>();
    for (const opt of options) {
      const g = opt.group || "";
      let list = byGroup.get(g);
      if (!list) {
        list = [];
        byGroup.set(g, list);
        out.push({ group: g, items: list });
      }
      list.push(opt);
    }
    return out;
  }, [options]);

  return (
    <div
      ref={wrapRef}
      className={cn(
        "themed-select-wrap nodrag nopan",
        size === "xs" && "themed-select-xs",
        open && "is-open",
        className
      )}
    >
      <button
        id={id}
        type="button"
        disabled={disabled}
        className="themed-select-trigger"
        data-value={value}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={(e) => {
          e.stopPropagation();
          if (!disabled) setOpen((prev) => !prev);
        }}
      >
        <span className="themed-select-trigger-text">{displayLabel}</span>
        <ChevronDown
          size={size === "xs" ? 12 : 14}
          strokeWidth={1.85}
          className={cn("themed-select-chevron", open && "is-open")}
          aria-hidden="true"
        />
      </button>

      {open ? (
        <div
          id={id ? `${id}-menu` : undefined}
          className={cn(
            "themed-select-menu nowheel nodrag nopan",
            direction === "up" ? "open-up" : "open-down",
            menuClassName
          )}
          role="listbox"
          aria-label={ariaLabel}
        >
          {sections.map((section, sIdx) => (
            <React.Fragment key={section.group || `sec-${sIdx}`}>
              {section.group ? (
                <div className="themed-select-group-label" role="presentation">
                  {section.group}
                </div>
              ) : null}
              {section.items.map((opt) => {
                const isSelected = opt.value === value;
                return (
                  <button
                    key={`${section.group}::${opt.value}`}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-select-option={opt.value}
                    className={cn("themed-select-option", isSelected && "active")}
                    onClick={(e) => {
                      e.stopPropagation();
                      setOpen(false);
                      onChange(opt.value);
                    }}
                  >
                    <span className="themed-select-option-label">{opt.label}</span>
                    {isSelected ? (
                      <Check size={12} strokeWidth={2.2} aria-hidden="true" />
                    ) : null}
                  </button>
                );
              })}
            </React.Fragment>
          ))}
        </div>
      ) : null}
    </div>
  );
};
