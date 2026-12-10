# Plan multisede en PDF carta (3 hojas). Uso: python3 diseno/armar-plan-multisede.py
from playwright.sync_api import sync_playwright
R = "/home/claude/crunchitos/"
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    pg = b.new_page(); pg.goto("file://" + R + "diseno/plan-multisede.html"); pg.wait_for_timeout(1200)
    pg.pdf(path=R + "public/admin/docs/crunchitos-plan-multisede.pdf", width="8.5in", height="11in", print_background=True, prefer_css_page_size=True)
    b.close()
