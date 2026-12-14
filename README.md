# Yuckmas Raffle Wheel

Raffle wheel for Toph's (@TophDotArt) "How the Yuck Stole Christmas" (ERC-1155 token #5 on 0x8b5e310a70522a00c8bf19e134e4476f20913d96).

- One ticket per edition held (Toph's own wallet excluded). Holders sync from Blockscout every ~10 minutes and on demand.
- The server draws the winner with `crypto.randomInt` (uniform over every remaining ticket), saves it to Postgres, then the page animates the wheel to it.
- Each win removes only the winning ticket. Winners, exclusions and renames live in Postgres, so every device sees the same state.
- Host actions (spin, undo, restore, exclude, rename) need the `HOST_PIN` env var, sent as the `x-host-pin` header.
- Public read-only log: `/api/winners.json`, `/api/winners.csv`.

Env: `DATABASE_URL`, `HOST_PIN` (6 digits), `PORT`.
