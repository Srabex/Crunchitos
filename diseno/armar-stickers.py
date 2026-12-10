# Arma los stickers de WhatsApp: 512×512 WebP transparente, borde blanco, <100 KB. Uso: python3 armar-stickers.py
import pathlib, io
from playwright.sync_api import sync_playwright
from PIL import Image, ImageFilter
aqui = pathlib.Path(__file__).resolve().parent
sal = aqui / "stickers"; sal.mkdir(exist_ok=True)
N = 16
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    pg = b.new_page(viewport={"width": 512, "height": 512})
    for i in range(N):
        pg.goto(f"file://{aqui}/stickers.html?s={i}"); pg.wait_for_timeout(500)
        im = Image.open(io.BytesIO(pg.screenshot(omit_background=True))).convert("RGBA")
        # achica un poco para dejar margen y pone borde blanco
        im = im.resize((468, 468), Image.LANCZOS)
        lienzo = Image.new("RGBA", (512, 512), (0, 0, 0, 0)); lienzo.paste(im, (22, 22), im)
        a = lienzo.split()[3].point(lambda v: 255 if v > 40 else 0).filter(ImageFilter.MaxFilter(13)).filter(ImageFilter.GaussianBlur(1))
        borde = Image.new("RGBA", (512, 512), (255, 255, 255, 255)); borde.putalpha(a)
        sombra = Image.new("RGBA", (512, 512), (0, 0, 0, 0)); sm = a.point(lambda v: v * 0.25)
        sombra.paste(Image.new("RGBA", (512, 512), (59, 34, 22, 255)), (0, 4), sm)
        final = Image.alpha_composite(Image.alpha_composite(sombra, borde), lienzo)
        for q in (90, 80, 70, 60):
            buf = io.BytesIO(); final.save(buf, "WEBP", quality=q)
            if buf.tell() < 95000: break
        (sal / f"crunchi-{i+1:02d}.webp").write_bytes(buf.getvalue())
        final.save(sal / f"crunchi-{i+1:02d}.png")
    b.close()
ico = Image.open(sal / "crunchi-08.png").resize((96, 96), Image.LANCZOS); ico.save(sal / "bandeja.png")
