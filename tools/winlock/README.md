# TD-010 Windows LockFileEx verification kit

Run on the owner's Windows PC (Node >= 20, PowerShell 5.1+):

```
node verify-winlock.mjs
```

Send back `winlock-results.json`. Until all tests pass on a real Windows
machine, TD-010 stays NOT VERIFIED and Windows concurrent export allocation
fails closed by design.
