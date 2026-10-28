import { useId, useSyncExternalStore } from "react";
import { Link } from "react-router-dom";
import { Check, ChevronDown, LogOut, Search } from "lucide-react";
import {
  Button,
  Combobox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  FormField,
  InlineAlert,
  Select,
  useTheme,
  type ComboboxOption,
} from "../design-system";

/** Pieces of the global header (design-standard 4.7). `AppHeader` in app-shell composes them. */

export type WorkspaceAccount = {
  name: string;
  /** Raw role value from the session; rendered as a capitalised label. */
  role?: string;
  organizationsHref: string;
  onSignOut: () => void;
};

/** "owner" -> "Owner". Raw role strings are never shown to people. */
export function roleLabel(role: string): string {
  const value = role.trim().replace(/[_-]+/g, " ");
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : "";
}

function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
}

export function GlobalSearchButton({ onOpen }: { onOpen: () => void }) {
  return (
    <Button
      variant="secondary"
      className="header-search"
      aria-label="Search workspace"
      aria-keyshortcuts="Control+K Meta+K"
      onClick={onOpen}
    >
      <Search aria-hidden="true" />
      <span className="header-search-label">Search</span>
      <kbd className="header-search-keys" aria-hidden="true">
        {isApplePlatform() ? "⌘K" : "Ctrl K"}
      </kbd>
    </Button>
  );
}

export function ThemeControl({ showLabel = false }: { showLabel?: boolean }) {
  const { preference, setPreference } = useTheme();
  const id = useId();
  return (
    <label className="theme-control" htmlFor={id}>
      <span className={showLabel ? undefined : "sr-only"}>Theme</span>
      <Select
        id={id}
        aria-label="Theme"
        value={preference}
        onChange={(event) =>
          setPreference(event.target.value as "system" | "light" | "dark")
        }
      >
        <option value="system">System theme</option>
        <option value="light">Light theme</option>
        <option value="dark">Dark theme</option>
      </Select>
    </label>
  );
}

const themeChoices = [
  { value: "system", label: "System theme" },
  { value: "light", label: "Light theme" },
  { value: "dark", label: "Dark theme" },
] as const;

/** Real `menu` (Radix): arrow keys, typeahead, Escape closes and returns focus to the trigger. */
export function AccountMenu({ account }: { account: WorkspaceAccount }) {
  const { preference, setPreference } = useTheme();
  const initials = account.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => Array.from(part)[0] ?? "")
    .join("")
    .toUpperCase();
  const role = account.role ? roleLabel(account.role) : "";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          className="account-trigger"
          aria-label="Account menu"
        >
          <span className="account-avatar" aria-hidden="true">
            {initials}
          </span>
          <ChevronDown className="account-chevron" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="account-menu-content">
        <DropdownMenuLabel className="account-identity">
          <strong>{account.name}</strong>
          {role && <span>{role}</span>}
        </DropdownMenuLabel>
        <DropdownMenuItem asChild>
          <Link to={account.organizationsHref}>All organizations</Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        {themeChoices.map((choice) => (
          <DropdownMenuItem
            key={choice.value}
            role="menuitemradio"
            aria-checked={preference === choice.value}
            icon={
              preference === choice.value ? (
                <Check />
              ) : (
                <span className="menu-check-space" />
              )
            }
            onSelect={() => setPreference(choice.value)}
          >
            {choice.label}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          icon={<LogOut />}
          onSelect={() => account.onSignOut()}
        >
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export type OrganizationSummary = { id: number; name: string; role?: string };
const NEW_ORGANIZATION = "__new-organization__";

/** Searchable organization switcher with a "New organization" entry (design-standard 4.7). */
export function OrganizationSwitcher({
  organizations,
  currentId,
  onSwitch,
  onCreate,
}: {
  organizations: readonly OrganizationSummary[];
  currentId: number;
  /** Navigates to the other organization; dirty-form blockers decide whether it happens. */
  onSwitch: (id: number) => void;
  onCreate: () => void;
}) {
  const options: ComboboxOption[] = [
    ...organizations.map((org) => ({
      value: String(org.id),
      label: org.name,
      description: org.role ? roleLabel(org.role) : undefined,
    })),
    {
      value: NEW_ORGANIZATION,
      label: "New organization",
      description: "Create another workspace",
    },
  ];
  return (
    <FormField label="Organization">
      <Combobox
        options={options}
        value={String(currentId)}
        emptyText="No matching organization"
        // Typing replaces the shown name instead of appending to it.
        onFocus={(event) => event.currentTarget.select()}
        onValueChange={(value) => {
          if (value === NEW_ORGANIZATION) onCreate();
          else if (value !== null && Number(value) !== currentId)
            onSwitch(Number(value));
        }}
      />
    </FormField>
  );
}

function subscribeConnectivity(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}
export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeConnectivity,
    () => navigator.onLine,
    () => true,
  );
}

/** Page-level condition, so a banner and not a page (design-standard 4.6). */
export function OfflineBanner() {
  const online = useOnline();
  if (online) return null;
  return (
    <div className="offline-banner">
      <InlineAlert tone="warning" title="You are offline">
        Changes cannot be saved until your connection returns. The data shown
        may be out of date.
      </InlineAlert>
    </div>
  );
}
