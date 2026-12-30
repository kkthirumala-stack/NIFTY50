# Emergency restore + adjust127

The commit `acb17560` accidentally replaced large files with placeholders.
Run these commands from a clone of the repo:

```bash
git fetch origin
git checkout 02a272d76b5d63754d75e6a721ce7b2100f986d0 -- Nifty_Strategy_Builder.html builder-dom.test.js
git apply adjust127.patch
git apply adjust127-test.patch
git add Nifty_Strategy_Builder.html builder-dom.test.js
git commit -m "adjust127: restore + Positions toolbar clean-up + VIX empty + collapsible banner"
git push origin main
```

After push, hard-refresh https://kkthirumala-stack.github.io/NIFTY50/ (Ctrl+Shift+R).
