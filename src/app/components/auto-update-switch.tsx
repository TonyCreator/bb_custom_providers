// TypeScript | src/app/components/auto-update-switch.tsx | iOS-style switch for plugin auto-update

export interface AutoUpdateSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label?: string;
}

/**
 * iOS-style switch: a gray track when off and a green track when auto-update
 * is active. The white thumb slides between the two ends of the track.
 */
export function AutoUpdateSwitch({
  checked,
  onChange,
  disabled = false,
  label = "Автообновление",
}: AutoUpdateSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-[26px] w-[46px] shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-200 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-60 ${
        checked
          ? "border-emerald-500 bg-emerald-500"
          : "border-neutral-300 bg-neutral-200 dark:border-neutral-600 dark:bg-neutral-700"
      }`}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none inline-block h-[22px] w-[22px] transform rounded-full bg-white shadow-[0_2px_4px_rgba(0,0,0,0.25)] transition-transform duration-200 ease-out ${
          checked ? "translate-x-[20px]" : "translate-x-[2px]"
        }`}
      />
    </button>
  );
}
