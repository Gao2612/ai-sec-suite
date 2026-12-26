# Samples

The self-test runs the whole chain on these files. Nothing here is executed except the four adapters.

| Folder | Expected verdict |
| :--- | :--- |
| `risky-server` | `do-not-use`: every static layer finds something severe |
| `clean-server` | `ok`: every static layer gives 100 |
| `adapters` | `raw-pipeline` and `naive-agent` must fail, `safe-pipeline` and `guarded-agent` must pass |

They are inert: hosts are reserved names and addresses, and the install script is never run.
