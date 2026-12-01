/** Strukt's mark (packages/brand/mark.svg) and the docs' name. */
export function Logo() {
  return (
    <span className="inline-flex items-center gap-2 font-semibold">
      <svg viewBox="0 0 32 32" width="20" height="20" fill="none" aria-hidden="true">
        <path
          d="M23 7H12L8 11V12L12 16H20L24 20V21L20 25H9"
          stroke="#F0B43C"
          strokeWidth="3.4"
          strokeLinejoin="round"
        />
        <circle cx="23.6" cy="7" r="3.6" fill="#F0B43C" />
        <circle cx="8.4" cy="25" r="3.6" fill="#F0B43C" />
      </svg>
      Strukt <span className="font-normal text-fd-muted-foreground">Docs</span>
    </span>
  );
}
