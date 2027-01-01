/** As much of a line as helps to judge it. */
const LONGEST = 240;

/** Names whose value is nobody's business. */
const NAME = String.raw`(?:pass(?:word|wd|phrase|code)?|pwd|(?<![a-z])(?:pw|pin|otp)(?![a-z])|mnemonic|seed[_-]?phrase|secret|token|credentials?|cookie|session(?:id)?|signature|auth(?:orization)?(?!or)|(?:api|access|private|client|account|signing|encryption|service|master)[_-]?key)`;
/** What can stand between a name and its value: more of the name, a closing quote or bracket, a type, and an operator. */
const LINK = String.raw`[\w-]{0,40}[\\"'\x60\])]{0,4}\s{0,9}(?::\s{0,3}[\w<>|[\]]{1,30}\s{0,3}=|[:=]{1,3}>?|\|\||\?\?|or\b|\()\s{0,9}[bfru]{0,2}`;
/** Not a value that is only a reference, as in `Bearer ${token}`. */
const NO_REFERENCE = String.raw`(?!(?:\w{1,20} )?\$?\{[^}]{1,80}\}\\?["'\x60])`;
/** A quote, and all up to the next one of its kind. That one can be missing, because the line was cut. */
const quoted = (value = "") => String.raw`(\\?["'\x60])${NO_REFERENCE}${value}(?:(?!\2)(?:\\.|[^\\])){3,}`;
const NOTHING = String.raw`(?!(?:null|none|nil|true|false|undefined|string|str|bytes)\b)`;

/**
 * Text that is a credential by what stands in front of it, or by what it looks
 * like. The groups stay and the rest goes. No such list is complete, so when in
 * doubt it masks, and code that may not be public is not shown at all unless
 * the user asks for it.
 */
const SECRETS: RegExp[] = [
  // The rest of a word that was cut off, which could be the end of a key.
  /^(…)[^\s"'`(){}[\].,;]{6,}/g,
  /(-----BEGIN [\w ]{0,40}-----).*/g,
  /(\bhooks\.slack\.com\/\w{1,20}\/|\bdiscord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/|\bapi\.telegram\.org\/(?:file\/)?bot|\bwebhook\.office\.com\/)[^\s"'`]+/gi,
  // password = "…", {"token": "…"}, setSecret("…"), and "--token", "…" in a list of arguments.
  new RegExp(`(${NAME}${LINK})${quoted()}`, "gi"),
  new RegExp(`(${NAME}[\\w-]{0,40}\\\\?["'\`]\\s{0,9},\\s{0,9})${quoted()}`, "gi"),
  // A key can also be the name of a field or a button, so here the value has to look like one.
  new RegExp(`(key${LINK})${quoted(String.raw`(?=[^\s"'\x60]*\d|[^\s"'\x60]{12})`)}`, "gi"),
  // A header or a setting inside a string: "Authorization: token …", 'session=…'.
  new RegExp(`(["'\`][\\w-]{0,40}(?:${NAME}|key)[\\w-]{0,40}\\s{0,3}[:=]\\s{0,3})(?!\\s)${NO_REFERENCE}[^"'\`]{3,}`, "gi"),
  // Without quotes, as in an env file, in YAML or on a command line. A reference such as token = args.token stays.
  /(\b[A-Z\d_]{0,40}(?:PASS|PWD|SECRET|TOKEN|KEY|CRED|AUTH|COOKIE|SESSION)[A-Z\d_]{0,40}=)[^\s"'`$(){}[\].,;]{3,}(?![\w.([])/g,
  new RegExp(`((?:${NAME}|key)[\\w-]{0,40}\\s{0,9}[:=]\\s{0,9})${NOTHING}(?=[^\\s"'\`]*\\d)[\\w+/=~!@#%^&*-]{6,}(?![\\w.([])`, "gi"),
  new RegExp(`^(\\W{0,9}[\\w.-]{0,40}${NAME}[\\w-]{0,40}\\s{0,9}[:=]\\s{0,9})${NOTHING}[^\\s.()[\\]{}$;,"'\`]{3,}$`, "gi"),
  new RegExp(`(--?[\\w-]{0,40}(?:${NAME}|key)[\\w-]{0,40}[ =]\\s{0,3}\\\\?["'\`]?)(?![-$])[^\\s"'\`]{3,}`, "gi"),
  /((?:\s-u|--user)[ =]{0,3}["'`]?[^\s:"'`$]{1,100}:)[^\s"'`$]+/g,
  /(\b(?:mysql\w*|mariadb\w*|sshpass)\b[^|;]{0,150}?\s-p|\bredis-cli\b[^|;]{0,150}?\s-a)\s?[^\s"'`$-][^\s"'`]*/g,
  /^(ENV\s\S{0,40}(?:PASS|PWD|SECRET|TOKEN|KEY|CRED|AUTH)\S{0,40}\s)\S+/g,
  // In an address: the part in front of the host, and what a parameter carries.
  /(:\/\/)(?!git@|\$?\{[^}]{1,80}\}(?::\$?\{[^}]{1,80}\})?@)[^\s/@"'`]{3,200}(?=@)/g,
  /([?&;][\w.-]{0,40}(?:key|sig|signature|token|secret|pass|pwd|auth|session|credential|code)[\w-]{0,20}=)[^&\s"'`#$]{3,}/gi,
  /(\b(?:Bearer|Basic)\s{1,9})[\w.+/=~-]{6,}/gi,
  // By its looks alone.
  /()\b(?:sk|pk|rk|gh[a-z]|github_pat|glpat|xox[a-z]|npm|hf|pypi|AKIA|ASIA|AIza|eyJ)[-_]?(?:(?=[\w-]*\d)[\w-]{8,}|\*{3})/g,
  /(["'`])(?=[^"'`]*\d)(?=[^"'`]*[a-z])(?=[^"'`]*[A-Z])[\w!@#%^&*+=~-]{8,}(?=["'`]|$)/g,
  /(["'`])(?=[^"'`]*\d)(?=[^"'`]*[a-z])(?=[^"'`]*[A-Z])[\w+/=]{32,}(?=["'`]|$)/g,
  // Long and mixed, but not the name that TypeScript gives an import, such as node_child_process_1.
  /()(?<![\w+=-])(?![a-z_]+_\d+\b)(?=[\w+=-]*\d)(?=[\w+=-]*[a-z])[\w+=-]{20,}/gi
];

const ASSIGNED = new RegExp(`${NAME}[^:=]{0,60}[:=]`, "i");

/**
 * The line of code that a tool objects to, fit for a report that ends up in
 * build logs and pull requests.
 */
export function excerpt(text: string): string {
  const short = withoutLogins(text.replace(/\s+/g, " ").trim().slice(0, 20 * LONGEST)).slice(0, LONGEST);
  const line = SECRETS.reduce((l, secret) => l.replace(secret, (_, ...rest: unknown[]) => `${rest.slice(0, rest.findIndex((r) => typeof r === "number")).join("")}***`), short);
  // Behind such a name any single word in quotes can be the value, as in ["admin", "…"], "a" + "…" or value="…".
  const named = ASSIGNED.exec(line);
  if (named === null) return line;
  const from = named.index + named[0].length;
  return line.slice(0, from) + line.slice(from).replace(/(["'`])(?!https?:)[^\s"'`$]{8,}(?=["'`]|$)/g, "$1***");
}

/** Keys that say by their first letters whose they are. */
const KEYS = /\b(?:gh[a-z]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|xox[a-z]-[\w-]{10,}|npm_\w{30,}|hf_\w{20,}|pypi-(?:Ag[\w-]{20,}|[\w-]{40,})|sk-(?=[\w-]{0,200}\d)[\w-]{20,}|AKIA[A-Z\d]{16}|AIza[\w-]{30,}|eyJ[\w-]{10,500}\.[\w-]{10,}(?:\.[\w-]*)?)/g;
/** What can stand in front of a host. Browsers and npm take a backslash for a slash, and do without one after `https:`. */
const SCHEME = String.raw`(\b(?:git\+)?(?:https?|ssh|ftp|git):[/\\]*|(?<![/\\])[/\\]{2,}|\b(?:github|gitlab|bitbucket|gist|sourcehut):)`;
const AUTHORITY = new RegExp(`${SCHEME}([^\\s/\\\\?#"'\`<>]+)`, "gi");
const ADDRESS = new RegExp(`${SCHEME}([^\\s"'\`<>]+)`, "gi");
/** `${TOKEN}` is the name of a secret and not the secret itself. */
const REFERENCE = String.raw`(?:\$?\{[^{}:\s]{1,80}\}|\$\w{1,80}|%[sd])`;
const LOGIN = new RegExp(`^(?:git|${REFERENCE}(?::${REFERENCE})?|([^:]*):(${REFERENCE}))?$`);
const PARAMETER = new RegExp(`([?&;#:][\\w.%[\\]-]{0,40}(?:key|sig|token|secret|pass|pwd|auth|session|credential|code|jwt)[\\w%[\\]-]{0,20}=)(?!${REFERENCE}(?:[&;#\\s"'\`<>,.)]|$))[^&\\s"'\`#<>]+`, "gi");

/**
 * Text with the logins taken out of the addresses in it. The host stays, and
 * so does the rest that says where something comes from. What a tool has
 * already masked in its own way comes out like the rest, so that two reports
 * can be compared.
 */
export function withoutLogins(text: string): string {
  return text
    // A password with a slash in it. Behind the colon could also be a port.
    .replace(ADDRESS, (all, scheme: string, rest: string) => (/^[^/\\?#@:[]*:(?!\d{0,5}(?:[/\\?#]|$)|\$?\{|%[sd])[^/\\?#@]*[/\\?#]/.test(rest) && rest.includes("@") ? `${scheme}***${rest.slice(rest.lastIndexOf("@"))}` : all))
    .replace(AUTHORITY, (all, scheme: string, authority: string) => {
      const at = authority.lastIndexOf("@");
      if (at < 0) return all;
      // `git` is who everyone is at GitHub.
      const [known, user, password] = LOGIN.exec(authority.slice(0, at)) ?? [];
      return `${scheme}${known === undefined ? "***" : user === undefined ? known : `***:${password}`}${authority.slice(at)}`;
    })
    .replace(PARAMETER, "$1***")
    // Under another name, by its looks. A commit has no capital letters.
    .replace(/([?&;][\w.-]{1,60}=)(?=[^&\s]{0,200}\d)(?=[^&\s]{0,200}[a-z])(?=[^&\s]{0,200}[A-Z])[\w+/=~%-]{20,}(?=[&#\s]|$)/g, "$1***")
    .replace(/(\bhooks\.slack\.com\/\w{1,20}\/)[\w/*-]{8,}|(\/webhooks\/\d{1,30}\/|\/bot\d{5,20}:)[\w-]{8,}/gi, "$1$2***")
    .replace(/(\b(?:Bearer|Basic)\s{1,9})(?=[\w.~+/=-]*\d)[\w.~+/=-]{16,}/gi, "$1***")
    .replace(KEYS, "***");
}
