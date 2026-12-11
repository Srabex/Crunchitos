import sys
from playwright.sync_api import sync_playwright
r,dur,out=sys.argv[1],float(sys.argv[2]),sys.argv[3]
import os; os.makedirs(out,exist_ok=True)
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome'); pg=b.new_page(viewport={'width':1080,'height':1920})
    pg.goto('file:///home/claude/crunchitos/diseno/reel-diciembre.html?r='+r); pg.wait_for_timeout(1500)
    for i in range(int(dur*30)):
        pg.evaluate('t=>setT(t)', i/30); pg.screenshot(path=f'{out}/f{i:04d}.png')
    b.close()
