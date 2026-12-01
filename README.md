# Value Picks · Live

Static page that tracks tonight's shared NBA value picks live.

- `data/picks.json`: the BettingPros share list, copied here nightly by `make_share_list.py` in the picks repo. Share picks only, never personal betting data.
- Live stats load in the visitor's browser from ESPN's public JSON (refreshes every 30 s, stops when all games are final).
- No build step: Vercel serves the folder as-is.

18+. For information and entertainment only. Not a guarantee. Bet responsibly.
