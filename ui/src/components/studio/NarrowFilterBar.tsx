import * as React from "react";
import { cn } from "../../lib/cn";
import type { FilterView } from "../../lib/studio-types";

export interface NarrowFilterBarProps {
  activeFilter: FilterView;
  counts: { all: number; image: number; video: number; queue: number };
  onSelectFilter: (filter: FilterView) => void;
}

const CHIPS: Array<{ id: FilterView; label: string }> = [
  { id: "all", label: "全部" },
  { id: "image", label: "图片" },
  { id: "video", label: "视频" },
  { id: "queue", label: "队列" },
];

export const NarrowFilterBar: React.FC<NarrowFilterBarProps> = ({
  activeFilter,
  counts,
  onSelectFilter,
}) => {
  return (
    <div className="narrow-filter-bar" id="narrow-filter-bar" aria-label="快捷筛选">
      {CHIPS.map(({ id, label }) => {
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
            <span>{label}</span>
            <span>{counts[id]}</span>
          </button>
        );
      })}
    </div>
  );
};
