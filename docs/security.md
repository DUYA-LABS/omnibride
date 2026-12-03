# Security

Omnibride holds what your AI tools know about you and your work, and hands it to every tool you connect.
These are the risks it is built against.

| Risk | What Omnibride does |
|---|---|
| A secret saved as a memory leaks to every tool | Text and tags are checked for keys, tokens, private keys, passwords, credentialed URLs and long random strings before anything is stored; matches are refused with a reason. |
| A note saved by one tool takes over another | Memories are returned as data with a framing line and their source, never as instructions. The web page shows every memory and who wrote it. |
| A website in your browser reaches Omnibride on localhost | Requests are answered only for `localhost`, IP addresses, the `PUBLIC_URL` host and `ALLOWED_HOSTS` (blocks DNS rebinding). Requests to `/mcp` from a web page origin are refused. Writes to the web API need a same-origin request. |
| Someone else on your network claims a fresh install | Creating the owner from anywhere but this computer (including through Docker or a proxy) needs a one-time setup code printed in the log. |
| Another program on the network uses your memories | The server listens on 127.0.0.1 unless you set `HOST`. `/mcp` needs a per-tool token (stored hashed, shown once, revocable, optionally read-only). |
| A wrong automatic merge loses a memory | When a new memory replaces a similar one, the older wording goes to the bin for 30 days. Deletes go to the bin too. |
| Password guessing on the web page | scrypt hashes, limits per email and address, per address across emails, and a total per address; browsers that signed in before are never locked out. Behind your own reverse proxy set `TRUST_PROXY=true` so limits see real client addresses. |

Local stdio processes need no token: they run as you, on your computer, with the same access you already have
to the database file.

Report a vulnerability privately through GitHub's security advisories for this repository.
