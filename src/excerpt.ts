/** As much of a line as helps to judge it. */
const LONGEST = 240;

/** Text that is a key or a password by what stands in front of it, or by what it looks like. What comes before it stays. */
const SECRETS: RegExp[] = [
  // password: "…", also when the quote does not close because the line was cut. The name can be the end of a longer one.
  /((?:pass(?:word|wd|phrase|code)?|secret|token|credentials?|api[_-]?key|(?:access|private|client|account|signing|encryption)[_-]?key|auth(?:orization)?)[\w-]{0,40}["'`\]]{0,2}\s{0,9}[:=]\s{0,9}["'`])[^"'`]{3,}/gi,
  // The same without quotes, as in an env file. A reference such as `token = args.token` stays readable.
  /((?:pass(?:word|wd|phrase|code)?|secret|token|credentials?|api[_-]?key|(?:access|private|client|account|signing|encryption)[_-]?key)[\w-]{0,40}\s{0,9}[:=]\s{0,9})(?=[^\s"'`]*\d)[\w+/=~!@#%^&*-]{6,}(?![\w.([])/gi,
  /(\b(?:Bearer|Basic)\s{1,9})[\w.+/=~-]{6,}/g,
  /(:\/\/[^\s/:@"'`]{0,100}:)[^\s/@"'`]{1,200}(?=@)/g,
  /(\b(?:sk|pk|rk|gh[a-z]|github_pat|glpat|xox[a-z]|npm|hf|pypi|AKIA|ASIA|AIza|eyJ)[-_]?)(?=[\w-]*\d)[\w-]{8,}/g,
  // Long and mixed, but not the name that TypeScript gives an import, such as node_child_process_1.
  /()(?<![\w+=-])(?![a-z_]+_\d+\b)(?=[\w+=-]*\d)(?=[\w+=-]*[a-z])[\w+=-]{20,}/gi
];

/**
 * The line of code that a tool objects to, fit for a report that ends up in
 * build logs and pull requests: without the credentials that it may hold.
 */
export function excerpt(text: string): string {
  const short = text.replace(/\s+/g, " ").trim().slice(0, LONGEST);
  return SECRETS.reduce((line, secret) => line.replace(secret, "$1***"), short);
}
