// TypeScript | src/app/components/field.tsx | Input whose label sits inside the field while it is empty and moves above it on focus or when filled

import { useId, useState, type KeyboardEvent, type ReactNode } from "react";

/** One shared box style, so every field in the plugin has the same height and border. */
const FIELD_BOX =
  "w-full rounded-md border border-border bg-background px-3 py-2 text-sm leading-5 text-foreground transition-colors focus:outline-none focus:ring-2 focus:ring-primary/40 disabled:opacity-60";

/**
 * The label row keeps its height while the label is hidden, so a field never
 * jumps when the label moves out of it.
 */
const LABEL_ROW =
  "mb-1 block h-4 truncate text-xs font-medium leading-4 text-muted-foreground transition-opacity duration-150";

const HINT_CLASS = "mt-1 text-[11px] text-muted-foreground";

export interface FieldInputProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "number" | "password" | "url" | "email";
  placeholder?: string;
  hint?: ReactNode;
  mono?: boolean;
  disabled?: boolean;
  required?: boolean;
  list?: string;
  min?: number;
  max?: number;
  maxLength?: number;
  autoComplete?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  className?: string;
}

export function FieldInput({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  hint,
  mono = false,
  disabled = false,
  required = false,
  list,
  min,
  max,
  maxLength,
  autoComplete,
  onKeyDown,
  className,
}: FieldInputProps) {
  const id = useId();
  const [focused, setFocused] = useState(false);
  const floating = focused || value.length > 0;

  return (
    <div className={className}>
      <label
        htmlFor={id}
        className={`${LABEL_ROW} ${floating ? "opacity-100" : "opacity-0"}`}
      >
        {label}
      </label>
      <input
        id={id}
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={onKeyDown}
        placeholder={floating ? placeholder : label}
        disabled={disabled}
        required={required}
        list={list}
        min={min}
        max={max}
        maxLength={maxLength}
        autoComplete={autoComplete}
        className={`${FIELD_BOX} ${mono ? "font-mono" : ""}`}
      />
      {hint ? <p className={HINT_CLASS}>{hint}</p> : null}
    </div>
  );
}

export interface FieldSelectProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
  className?: string;
}

export function FieldSelect({
  label,
  value,
  onChange,
  children,
  hint,
  disabled = false,
  className,
}: FieldSelectProps) {
  const id = useId();

  return (
    <div className={className}>
      <label htmlFor={id} className={`${LABEL_ROW} opacity-100`}>
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        className={`${FIELD_BOX} pr-8`}
      >
        {children}
      </select>
      {hint ? <p className={HINT_CLASS}>{hint}</p> : null}
    </div>
  );
}
