import { TriangleAlertIcon, XIcon } from "lucide-react";
import * as React from "react";
import { Button } from "~/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "~/components/ui/combobox";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { EVERYONE_LABEL } from "~/lib/deployment-text";
import { cn } from "~/lib/utils";

export type Visibility = "everyone" | "private" | "selected";
export type Access = {
  visibility: Visibility;
  emails: Array<string>;
  editors?: Array<string>;
  everyoneCanEdit?: boolean;
};

type Person = { email: string; name: string | null };
const roles = [
  { value: "viewer", label: "Can view" },
  { value: "editor", label: "Can edit" },
];

function AccessSelect({
  label,
  items,
  value,
  onChange,
  disabled,
  compact = false,
}: {
  label: string;
  items: Array<{ value: string; label: string; disabled?: boolean }>;
  value: string;
  onChange: (next: string) => void;
  disabled: boolean;
  compact?: boolean;
}) {
  return (
    <Select
      items={items}
      value={value}
      disabled={disabled}
      onValueChange={(next) => next && onChange(next)}
    >
      <SelectTrigger
        aria-label={label}
        className={
          compact
            ? "shrink-0 border-transparent hover:bg-muted dark:bg-transparent max-[440px]:px-1.5"
            : "min-w-0 flex-1 py-1 data-[size=default]:h-auto min-h-8 max-[440px]:px-1.5"
        }
      >
        <SelectValue className="min-w-0">
          <span className="whitespace-normal wrap-anywhere">
            {items.find((item) => item.value === value)?.label}
          </span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        align={compact ? "end" : "start"}
        alignItemWithTrigger={false}
        className="w-max min-w-36"
      >
        <SelectGroup>
          {items.map((item) => (
            <SelectItem
              key={item.value}
              value={item.value}
              disabled={item.disabled}
              className={item.value === "remove" ? "text-destructive" : undefined}
            >
              {item.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function ShareAccess({
  value,
  onChange,
  disabled = false,
}: {
  value: Access;
  onChange: (next: Access) => void;
  disabled?: boolean;
}) {
  const { me, people, names } = usePeople();
  const { emails, editors = [], everyoneCanEdit = false } = value;
  const everyone = value.visibility === "everyone";
  const domain = me?.email.split("@")[1];
  const general = [
    { value: "invited", label: emails.length ? "Invited people" : "Only me" },
    { value: "everyone", label: EVERYONE_LABEL },
  ];
  const search = React.useRef<HTMLDivElement>(null);
  function update(emails: Array<string>, nextEditors = editors) {
    onChange({
      ...value,
      emails,
      editors: nextEditors,
      visibility: everyone ? "everyone" : emails.length ? "selected" : "private",
    });
  }
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-1.5 border-b pb-3">
        <span className="text-xs font-medium text-muted-foreground">General access</span>
        <div className="flex items-center gap-1">
          <AccessSelect
            label="General access"
            disabled={disabled}
            items={general}
            value={everyone ? "everyone" : "invited"}
            onChange={(next) =>
              onChange({
                ...value,
                visibility:
                  next === "everyone" ? "everyone" : emails.length ? "selected" : "private",
                everyoneCanEdit: false,
              })
            }
          />
          {everyone && (
            <AccessSelect
              compact
              label="Everyone’s role"
              disabled={disabled}
              items={roles}
              value={everyoneCanEdit ? "editor" : "viewer"}
              onChange={(next) => onChange({ ...value, everyoneCanEdit: next === "editor" })}
            />
          )}
        </div>
      </div>
      <div ref={search}>
        <PeopleSearch
          people={people}
          names={names}
          added={me ? [...emails, me.email] : emails}
          disabled={disabled}
          onAdd={(email) => update([...emails, email])}
        />
      </div>
      <ul className="-m-1 p-1 flex max-h-[40dvh] min-h-11 flex-col gap-1 overflow-y-auto">
        {me && (
          <PersonRow email={me.email} name={me.name} suffix="(you)">
            <span className="pr-2 text-sm text-muted-foreground">Owner</span>
          </PersonRow>
        )}
        {emails
          .filter((email) => email !== me?.email)
          .map((email) => (
            <PersonRow
              key={email}
              email={email}
              name={names.get(email) ?? null}
              unknown={!names.has(email)}
              warning={
                domain && !email.endsWith(`@${domain}`)
                  ? `Outside ${domain}. Cloudflare Access can block this person.`
                  : undefined
              }
            >
              <AccessSelect
                compact
                label={`Role for ${email}`}
                disabled={disabled}
                items={[
                  { ...roles[0], disabled: everyoneCanEdit },
                  roles[1],
                  { value: "remove", label: "Remove" },
                ]}
                value={everyoneCanEdit || editors.includes(email) ? "editor" : "viewer"}
                onChange={(next) => {
                  const rest = editors.filter((item) => item !== email);
                  if (next === "remove") {
                    update(
                      emails.filter((item) => item !== email),
                      rest,
                    );
                    search.current?.querySelector("input")?.focus();
                  } else update(emails, next === "editor" ? [...rest, email] : rest);
                }}
              />
            </PersonRow>
          ))}
      </ul>
    </div>
  );
}

/**
 * Picks one person to become a nap's new owner. Suggestions leave out the caller, who owns it
 * already.
 */
export function OwnerPicker({
  value,
  onChange,
  disabled = false,
}: {
  value: string;
  onChange: (email: string) => void;
  disabled?: boolean;
}) {
  const { people, names } = usePeople();
  if (value) {
    return (
      <ul className="flex flex-col gap-1">
        <PersonRow email={value} name={names.get(value) ?? null} unknown={!names.has(value)}>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={disabled}
            aria-label={`Choose someone other than ${value}`}
            onClick={() => onChange("")}
          >
            <XIcon />
          </Button>
        </PersonRow>
      </ul>
    );
  }
  return (
    <PeopleSearch
      people={people}
      names={names}
      added={[]}
      disabled={disabled}
      placeholder="Search for the new owner…"
      onAdd={onChange}
    />
  );
}

/** The caller and known Nap users in their email domain, from /api/people. */
function usePeople() {
  const [me, setMe] = React.useState<Person | null>(null);
  const [people, setPeople] = React.useState<Array<Person>>([]);

  React.useEffect(() => {
    let cancelled = false;
    fetch("/api/people")
      .then(
        (response): Promise<{ me?: Person; people?: Array<Person> }> =>
          response.ok ? response.json() : Promise.resolve({}),
      )
      .then((body) => {
        if (cancelled) return;
        setMe(body.me ?? null);
        setPeople(body.people ?? []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const names = React.useMemo(
    () => new Map(people.map((person) => [person.email, person.name])),
    [people],
  );
  return { me, people, names };
}

function PersonRow({
  email,
  name,
  suffix,
  unknown = false,
  warning,
  children,
}: {
  email: string;
  name: string | null;
  suffix?: string;
  unknown?: boolean;
  warning?: string;
  children: React.ReactNode;
}) {
  return (
    <li className="flex flex-col gap-1 py-1">
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-medium uppercase",
            unknown ? "border border-dashed text-muted-foreground" : "bg-muted",
          )}
        >
          {(name ?? email).charAt(0)}
        </span>
        <span title={email} className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm">
            {name ?? email}
            {suffix && <span className="text-muted-foreground"> {suffix}</span>}
          </span>
          {name && <span className="truncate text-xs text-muted-foreground">{email}</span>}
        </span>
        {children}
      </div>
      {warning && (
        <p className="flex items-start gap-1.5 pl-11 text-xs text-amber-600 dark:text-amber-400">
          <TriangleAlertIcon className="mt-px size-3.5 shrink-0" />
          {warning}
        </p>
      )}
    </li>
  );
}

function PeopleSearch({
  people,
  names,
  added,
  disabled,
  placeholder = "Add people by name or address",
  onAdd,
}: {
  people: Array<Person>;
  names: Map<string, string | null>;
  added: Array<string>;
  disabled: boolean;
  placeholder?: string;
  onAdd: (email: string) => void;
}) {
  const anchor = React.useRef<HTMLDivElement | null>(null);
  const [input, setInput] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const highlighted = React.useRef<string | undefined>(undefined);

  const typed = input.trim().toLowerCase();
  // People already added are left out, so selecting can only add, never remove.
  // A full address that is not a known person can still be added.
  const options = React.useMemo(() => {
    const addedSet = new Set(added);
    const known = people.map((person) => person.email).filter((email) => !addedSet.has(email));
    return EMAIL_PATTERN.test(typed) && !names.has(typed) && !addedSet.has(typed)
      ? [typed, ...known]
      : known;
  }, [people, names, typed, added]);

  function matches(email: string, query: string) {
    const q = query.trim().toLowerCase();
    if (!q || email === q) return true;
    return email.includes(q) || Boolean(names.get(email)?.toLowerCase().includes(q));
  }

  function add(email: string) {
    onAdd(email);
    setInput("");
  }

  return (
    <Combobox
      multiple
      items={options}
      value={added}
      onValueChange={(next: Array<string>, details) => {
        // Base UI clears all selected values on Escape while the popup is closed.
        if (details.reason === "escape-key") return;
        const email = next.find((item) => !added.includes(item));
        if (email) add(email);
      }}
      inputValue={input}
      onInputValueChange={setInput}
      open={open && typed.length > 0}
      onOpenChange={setOpen}
      onItemHighlighted={(email: string | undefined) => {
        highlighted.current = email;
      }}
      filter={matches}
      itemToStringLabel={(email: string) => names.get(email) ?? email}
      autoHighlight
      disabled={disabled}
    >
      <div ref={anchor}>
        <ComboboxInput
          showTrigger={false}
          className="w-full"
          // Not the user's own address: keep browser autofill and password managers away.
          // type="search": Bitwarden and 1Password skip search fields, and data-bwignore is
          // opt-in. Chrome guesses from name/id/label/placeholder, so none of them may say
          // "email", "name", "user" or "login".
          type="search"
          inputMode="text"
          name="share-with"
          enterKeyHint="done"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          data-1p-ignore
          data-lpignore="true"
          data-bwignore
          data-form-type="other"
          aria-label="Add a person"
          placeholder={placeholder}
          onKeyDown={(event) => {
            // Tab adds the highlighted person, like Enter.
            if (event.key !== "Tab" || event.shiftKey || !open || !typed) return;
            const email = highlighted.current;
            if (!email || !options.includes(email)) return;
            event.preventDefault();
            add(email);
          }}
        />
      </div>
      {/* Anchor to the whole field, not the inner input, so the popup lines up with it. */}
      <ComboboxContent anchor={anchor}>
        <ComboboxEmpty>No match. Type a full address.</ComboboxEmpty>
        <ComboboxList>
          {(email: string) => {
            const name = names.get(email);
            return (
              <ComboboxItem key={email} value={email} className="group/person gap-3 py-1.5 pr-2">
                <span
                  aria-hidden
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium uppercase",
                    name === undefined ? "border border-dashed text-muted-foreground" : "bg-muted",
                  )}
                >
                  {(name ?? email).charAt(0)}
                </span>
                <span title={email} className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{name ?? email}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {name ? email : "Invite by address"}
                  </span>
                </span>
                <span className="hidden shrink-0 text-xs text-muted-foreground group-data-highlighted/person:inline">
                  tab to add
                </span>
              </ComboboxItem>
            );
          }}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
