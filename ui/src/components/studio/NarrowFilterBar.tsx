import * as React from "react";
import { cn } from "../../lib/cn";
import { useI18n, type I18nKey } from "../../lib/i18n";
import type { FilterView } from "../../lib/studio-types";

export interface NarrowFilterBarProps {
  activeFilter: FilterView;
  counts: { all: number; image: number; video: number; queue: number };
  onSelectFilter: (filter: FilterView) => void;
}

const CHIPS: Array<{ id: FilterView; labelKey: I18nKey }> = [
  { id: "all", labelKey: "filterAll" },
  { id: "image", labelKey: "filterImage" },
  { id: "video", labelKey: "filterVideo" },
  { id: "queue", labelKey: "filterQueue" },
];

export const NarrowFilterBar: React.FC<NarrowFilterBarProps> = ({
  activeFilter,
  counts,
  onSelectFilter,
}) => {
  const { t } = useI18n();
  return (
    <div className="narrow-filter-bar" id="narrow-filter-bar" aria-label={t("mediaCategories")}>
      {CHIPS.map(({ id, labelKey }) => {
        const isActive = activeFilter === id;
        return (
          <button
            key={id}
            className={cn("narrow-filter-chip", isActive && "active")}
            id={`chip-filter-${id}`}
            data-narrow-filter={id}
            type="button"
            aria-pressed={isActive}
            onClick={() => onSelectFilter(id)}
          >
            <span>{t(labelKey)}</span>
            <span>{counts[id]}</span>
          </button>
        );
      })}
    </div>
  );
};
