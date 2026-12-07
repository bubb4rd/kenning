import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FloatingLayer, useFloatingPosition } from "./Floating.tsx";
import { CheckIcon, ChevronUpDownIcon, SearchIcon } from "./Icons.tsx";

/* ---------- Select (WAI-ARIA select-only combobox with a portal listbox) ---------- */

export interface SelectOption<T extends string = string> {
  value: T;
  label: React.ReactNode;
  /** Plain text for typeahead and search; defaults to `label` when that is a string. */
  textValue?: string;
  /** Short mono prefix, such as an objective ID. Typeahead matches it too ("2.3"). */
  code?: string;
  /** Leading slot, such as a status dot or an emblem. */
  leading?: React.ReactNode;
  /** Trailing meta, such as a count. */
  meta?: React.ReactNode;
  disabled?: boolean;
}

export interface SelectGroup<T extends string = string> {
  label: React.ReactNode;
  leading?: React.ReactNode;
  options: Array<SelectOption<T>>;
}

export type SelectItem<T extends string = string> = SelectOption<T> | SelectGroup<T>;

export interface SelectProps<T extends string> {
  value: T | "" | null | undefined;
  onChange: (value: T) => void;
  options: Array<SelectItem<T>>;
  placeholder?: string;
  /** md sits beside 36px text inputs; sm fits toolbars and filter rails. */
  size?: "md" | "sm";
  /** inline: compact answer cell that sizes itself to its longest option. */
  variant?: "default" | "inline";
  disabled?: boolean;
  /** Pinned filter field at the top of the list, for long lists (model names). */
  searchable?: boolean;
  /** Graded PBQ answer state. */
  tone?: "pass" | "fail";
  placement?: "bottom" | "right";
  id?: string;
  className?: string;
  /** Replaces the default trigger look entirely (the sidebar pack switcher). */
  triggerClassName?: string;
  renderTrigger?: (selected: SelectOption<T> | undefined, open: boolean) => React.ReactNode;
  onFocus?: React.FocusEventHandler<HTMLButtonElement>;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}

const TYPEAHEAD_MS = 500;
const PAGE_STEP = 10;

function isGroup<T extends string>(item: SelectItem<T>): item is SelectGroup<T> {
  return (item as SelectGroup<T>).options !== undefined;
}

function textOf<T extends string>(opt: SelectOption<T>): string {
  return opt.textValue ?? (typeof opt.label === "string" ? opt.label : String(opt.value));
}

function isPrintable(e: React.KeyboardEvent) {
  return e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey;
}

interface Section<T extends string> {
  key: string;
  label?: React.ReactNode;
  leading?: React.ReactNode;
  rows: Array<{ opt: SelectOption<T>; idx: number }>;
}

export function Select<T extends string>({
  value,
  onChange,
  options,
  placeholder,
  size = "md",
  variant = "default",
  disabled = false,
  searchable = false,
  tone,
  placement = "bottom",
  id,
  className = "",
  triggerClassName,
  renderTrigger,
  onFocus,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
}: SelectProps<T>) {
  const uid = useId();
  const listId = `${uid}-list`;
  const labelId = `${uid}-label`;
  const valueId = `${uid}-value`;
  const optId = (idx: number) => `${uid}-opt-${idx}`;

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const typeRef = useRef({ buffer: "", at: 0 });
  const scrollOnActive = useRef(true);

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [query, setQuery] = useState("");

  // Flatten groups once; every option keeps one index for ids and navigation.
  const { flat, sections } = useMemo(() => {
    const flatOpts: Array<SelectOption<T>> = [];
    const secs: Array<Section<T>> = [];
    let loose: Section<T> | null = null;
    options.forEach((item, i) => {
      if (isGroup(item)) {
        loose = null;
        secs.push({
          key: `g${i}`,
          label: item.label,
          leading: item.leading,
          rows: item.options.map((opt) => ({ opt, idx: flatOpts.push(opt) - 1 })),
        });
      } else {
        if (!loose) {
          loose = { key: `o${i}`, rows: [] };
          secs.push(loose);
        }
        loose.rows.push({ opt: item, idx: flatOpts.push(item) - 1 });
      }
    });
    return { flat: flatOpts, sections: secs };
  }, [options]);

  const selectedIdx = flat.findIndex((o) => o.value === value);
  const selected = selectedIdx >= 0 ? flat[selectedIdx] : undefined;

  const q = searchable ? query.trim().toLowerCase() : "";
  const matches = useCallback(
    (opt: SelectOption<T>) =>
      !q || textOf(opt).toLowerCase().includes(q) || (opt.code ?? "").toLowerCase().includes(q),
    [q],
  );
  const visibleSections = useMemo(
    () => sections.map((s) => ({ ...s, rows: s.rows.filter((r) => matches(r.opt)) })).filter((s) => s.rows.length > 0),
    [sections, matches],
  );
  /** Indices the keyboard can land on, in display order. */
  const navigable = useMemo(
    () => visibleSections.flatMap((s) => s.rows.filter((r) => !r.opt.disabled).map((r) => r.idx)),
    [visibleSections],
  );

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setQuery("");
    typeRef.current.buffer = "";
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);
  const closeQuietly = useCallback(() => close(false), [close]);

  const openList = (start: "selected" | "first" | "last" = "selected") => {
    if (disabled) return;
    const enabled = flat.flatMap((o, i) => (o.disabled ? [] : [i]));
    let next = -1;
    if (start === "first") next = enabled[0] ?? -1;
    else if (start === "last") next = enabled[enabled.length - 1] ?? -1;
    else next = selectedIdx >= 0 && !flat[selectedIdx]!.disabled ? selectedIdx : (enabled[0] ?? -1);
    scrollOnActive.current = true;
    setActive(next);
    setOpen(true);
  };

  const commit = (idx: number, refocus = true) => {
    const opt = flat[idx];
    if (opt && !opt.disabled && opt.value !== value) onChange(opt.value);
    close(refocus);
  };

  const moveBy = (delta: number) => {
    if (navigable.length === 0) return;
    const pos = navigable.indexOf(active);
    const from = pos < 0 ? (delta > 0 ? -1 : navigable.length) : pos;
    const to = Math.max(0, Math.min(navigable.length - 1, from + delta));
    scrollOnActive.current = true;
    setActive(navigable[to]!);
  };

  /** Prefix match on code or label; repeating one letter cycles through its matches. */
  const typeahead = (ch: string) => {
    const now = Date.now();
    const st = typeRef.current;
    st.buffer = now - st.at > TYPEAHEAD_MS ? ch : st.buffer + ch;
    st.at = now;
    const buf = st.buffer.toLowerCase();
    const repeat = buf.length > 1 && [...buf].every((c) => c === buf[0]);
    const needle = repeat ? buf[0]! : buf;
    const enabled = flat.flatMap((o, i) => (o.disabled ? [] : [i]));
    if (enabled.length === 0) return;
    const startPos = Math.max(0, enabled.indexOf(active));
    const offset = needle.length === 1 ? 1 : 0;
    for (let k = 0; k < enabled.length; k++) {
      const idx = enabled[(startPos + offset + k) % enabled.length]!;
      const opt = flat[idx]!;
      if ((opt.code ?? "").toLowerCase().startsWith(needle) || textOf(opt).toLowerCase().startsWith(needle)) {
        scrollOnActive.current = true;
        setActive(idx);
        return;
      }
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      const opener =
        e.key === "Enter" || e.key === " " || e.key === "ArrowDown" || e.key === "ArrowUp"
          ? "selected"
          : e.key === "Home"
            ? "first"
            : e.key === "End"
              ? "last"
              : null;
      if (opener && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        e.stopPropagation();
        openList(opener);
      } else if (isPrintable(e)) {
        // Letters open the list (on the first match); they never reach study/exam shortcuts.
        e.preventDefault();
        e.stopPropagation();
        openList();
        if (searchable) setQuery(e.key);
        else typeahead(e.key);
      }
      return;
    }

    // While open, no key leaves the picker: Arrow/Enter/Escape/letters are ours, not global shortcuts.
    e.stopPropagation();
    if (e.metaKey || e.ctrlKey) return;
    const inSearch = e.target === searchRef.current;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        moveBy(1);
        return;
      case "ArrowUp":
        e.preventDefault();
        if (e.altKey) commit(active);
        else moveBy(-1);
        return;
      case "Home":
      case "End":
        if (inSearch) return;
        e.preventDefault();
        scrollOnActive.current = true;
        setActive((e.key === "Home" ? navigable[0] : navigable[navigable.length - 1]) ?? -1);
        return;
      case "PageDown":
        e.preventDefault();
        moveBy(PAGE_STEP);
        return;
      case "PageUp":
        e.preventDefault();
        moveBy(-PAGE_STEP);
        return;
      case "Enter":
        e.preventDefault();
        if (active >= 0) commit(active);
        else close(true);
        return;
      case "Escape":
        e.preventDefault();
        close(true);
        return;
      case "Tab": {
        // Take the active option. Focus returns to the trigger first so Tab continues from there.
        const opt = flat[active];
        if (opt && !opt.disabled && opt.value !== value) onChange(opt.value);
        close(inSearch);
        return;
      }
      case " ":
        if (inSearch) return;
        e.preventDefault();
        if (typeRef.current.buffer && Date.now() - typeRef.current.at <= TYPEAHEAD_MS) typeahead(" ");
        else if (active >= 0) commit(active);
        return;
      default:
        if (!inSearch && isPrintable(e)) {
          e.preventDefault();
          typeahead(e.key);
        }
    }
  };

  // Searching resets the active row to the first match.
  useEffect(() => {
    if (!open || !searchable) return;
    scrollOnActive.current = true;
    setActive(navigable[0] ?? -1);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the query changes
  }, [query]);

  // Keep the active row in view when the keyboard moves it (not when the pointer does).
  useLayoutEffect(() => {
    if (!open || active < 0 || !scrollOnActive.current) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  useLayoutEffect(() => {
    if (open && searchable) searchRef.current?.focus({ preventScroll: true });
  }, [open, searchable]);

  // Pointer down outside closes; so does leaving the window.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (triggerRef.current?.contains(t) || popRef.current?.contains(t)) return;
      // A <label> wrapping the trigger forwards its click to the trigger, which toggles it.
      if (triggerRef.current?.closest("label")?.contains(t)) return;
      close(false);
    };
    const onWindowBlur = () => close(false);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [open, close]);

  // Focus leaving both trigger and popover (Tab, Cmd+K palette) closes the list.
  const onBlur = (e: React.FocusEvent) => {
    if (!open) return;
    const next = e.relatedTarget as Node | null;
    if (next && (triggerRef.current?.contains(next) || popRef.current?.contains(next))) return;
    close(false);
  };

  useFloatingPosition(open, triggerRef, popRef, {
    placement,
    gap: placement === "right" ? 8 : 4,
    matchWidth: placement !== "right",
    maxHeight: 320,
    onAnchorLost: closeQuietly,
  });

  const triggerClasses = triggerClassName
    ? `${triggerClassName} ${open ? "is-open" : ""}`.trim()
    : [
        "k-select",
        `k-select-${variant === "inline" ? "inline" : size}`,
        open ? "is-open" : "",
        selected ? "" : "is-placeholder",
        tone ? `is-${tone}` : "",
        className,
      ]
        .filter(Boolean)
        .join(" ");

  const listSize = size === "sm" || variant === "inline" ? "sm" : "md";

  const selectedText = selected ? `${selected.code ? `${selected.code} ` : ""}${textOf(selected)}` : (placeholder ?? "Choose");
  const triggerLabelledBy = [ariaLabel ? labelId : ariaLabelledBy, valueId].filter(Boolean).join(" ") || undefined;
  const triggerIsCombobox = !(searchable && open);

  return (
    <>
      {ariaLabel && (
        <span id={labelId} className="k-sr">
          {ariaLabel}
        </span>
      )}
      <button
        ref={triggerRef}
        type="button"
        id={id}
        role={triggerIsCombobox ? "combobox" : undefined}
        aria-haspopup={searchable ? "dialog" : "listbox"}
        aria-expanded={open}
        aria-controls={open && triggerIsCombobox ? listId : undefined}
        aria-activedescendant={open && !searchable && active >= 0 ? optId(active) : undefined}
        aria-labelledby={triggerLabelledBy}
        aria-describedby={ariaDescribedBy}
        aria-invalid={tone === "fail" ? true : undefined}
        disabled={disabled}
        className={triggerClasses}
        onClick={() => (open ? close(true) : openList())}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        onFocus={onFocus}
      >
        {renderTrigger ? (
          <>
            <span id={valueId} className="k-sr">
              {selectedText}
            </span>
            <span aria-hidden="true" style={{ display: "contents" }}>
              {renderTrigger(selected, open)}
            </span>
          </>
        ) : (
          <>
            <span id={valueId} className="k-select-value">
              {selected ? (
                <>
                  {selected.leading && <span className="k-select-lead">{selected.leading}</span>}
                  {selected.code && <span className="k-select-code">{selected.code}</span>}
                  <span className="k-select-text">{selected.label}</span>
                </>
              ) : (
                <span className="k-select-text">{placeholder ?? "Choose…"}</span>
              )}
            </span>
            {variant === "inline" && (
              // Invisible copies of every label give the cell its widest width, so it never jumps.
              <span className="k-select-sizer" aria-hidden="true">
                {placeholder && <span>{placeholder}</span>}
                {flat.map((o, i) => (
                  <span key={i}>{o.label}</span>
                ))}
              </span>
            )}
            <ChevronUpDownIcon size={12} className="k-select-chevron" />
          </>
        )}
      </button>

      {open && (
        <FloatingLayer>
          <div
            ref={popRef}
            className={`k-float k-select-pop k-select-pop-${listSize}`}
            data-k-popover=""
            onMouseDown={(e) => {
              // Keep focus on the trigger (or the search field) while clicking rows.
              if (e.target !== searchRef.current) e.preventDefault();
            }}
          >
            {searchable && (
              <div className="k-select-search">
                <SearchIcon size={14} />
                <input
                  ref={searchRef}
                  type="text"
                  role="combobox"
                  aria-expanded="true"
                  aria-controls={listId}
                  aria-autocomplete="list"
                  aria-activedescendant={active >= 0 ? optId(active) : undefined}
                  aria-label={ariaLabel ? `Filter ${ariaLabel}` : "Filter options"}
                  placeholder="Filter…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={onKeyDown}
                  onBlur={onBlur}
                />
              </div>
            )}
            <div
              ref={listRef}
              id={listId}
              role="listbox"
              aria-label={ariaLabel}
              aria-labelledby={ariaLabel ? undefined : ariaLabelledBy}
              className="k-select-list"
            >
              {visibleSections.map((s) => {
                const rows = s.rows.map(({ opt, idx }) => {
                  const isSel = idx === selectedIdx;
                  return (
                    <div
                      key={idx}
                      id={optId(idx)}
                      data-idx={idx}
                      role="option"
                      aria-selected={isSel}
                      aria-disabled={opt.disabled || undefined}
                      className={[
                        "k-select-opt",
                        idx === active ? "is-active" : "",
                        isSel ? "is-selected" : "",
                        opt.disabled ? "is-disabled" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      onPointerMove={() => {
                        if (opt.disabled || idx === active) return;
                        scrollOnActive.current = false;
                        setActive(idx);
                      }}
                      onClick={() => !opt.disabled && commit(idx)}
                    >
                      {opt.leading && <span className="k-select-lead">{opt.leading}</span>}
                      {opt.code && <span className="k-select-code">{opt.code}</span>}
                      <span className="k-select-text">{opt.label}</span>
                      {opt.meta !== undefined && <span className="k-select-meta">{opt.meta}</span>}
                      <span className="k-select-check">{isSel && <CheckIcon size={14} />}</span>
                    </div>
                  );
                });
                if (s.label === undefined) return <React.Fragment key={s.key}>{rows}</React.Fragment>;
                const headId = `${uid}-${s.key}`;
                return (
                  <div key={s.key} role="group" aria-labelledby={headId} className="k-select-group">
                    <div id={headId} className="k-select-group-head" role="presentation">
                      {s.leading}
                      <span>{s.label}</span>
                    </div>
                    {rows}
                  </div>
                );
              })}
            </div>
            {visibleSections.length === 0 && (
              <p className="k-select-empty" role="status" aria-live="polite">
                {query.trim() ? `No matches for “${query}”.` : "No options available."}
              </p>
            )}
          </div>
        </FloatingLayer>
      )}
    </>
  );
}
