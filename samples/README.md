# Samples

The self-test runs the whole chain on these files, one set for each verdict. Nothing here is executed except the adapters.

| Set | Files | Expected verdict |
| :--- | :--- | :--- |
| Risky | `risky-server`, `raw-pipeline`, `naive-agent` | `do-not-use`: every layer finds something severe |
| Clean | `clean-server`, `safe-pipeline`, `guarded-agent` | `ok`: every layer gives 100 |
| Review | `review-server` | `review`: one open port and nothing else |
| Unread | `unread-server`, `partial-pipeline` | `incomplete`: nothing wrong, but there is Rust code that no rule reads and a pipeline that covers only some checks |

They are inert: hosts are reserved names and addresses, and the install script is never run.
