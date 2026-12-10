# PDF "a prueba de celular": cada hoja es una imagen (así se ve igual en cualquier visor) + las ligas encima.
from playwright.sync_api import sync_playwright
from pypdf import PdfWriter, PdfReader
from pypdf.generic import ArrayObject
from PIL import Image
import io
R="/home/claude/crunchitos/"
pdfs=[]; jpgs=[]
with sync_playwright() as p:
    b=p.chromium.launch(executable_path="/usr/bin/google-chrome")
    for i,f in enumerate(["emprendedores.html","emprendedores-p2.html","emprendedores-p3.html"],1):
        pg=b.new_page(viewport={"width":816,"height":1056},device_scale_factor=3)
        pg.goto("file://"+R+"diseno/"+f); pg.wait_for_timeout(1200)
        png=pg.screenshot(type="png")
        im=Image.open(io.BytesIO(png)).convert("RGB")
        im.resize((1632,2112),Image.LANCZOS).save(R+f"public/admin/docs/crunchitos-emprende-hoja{i}.jpg",quality=90)
        buf=io.BytesIO(); im.save(buf,format="PDF",resolution=288.0); pdfs.append(buf.getvalue())
        o=io.BytesIO(pg.pdf(width="8.5in",height="11in",print_background=True)); jpgs.append(o)  # PDF de Chrome solo para sacar dónde van las ligas
    b.close()
w=PdfWriter()
for i,data in enumerate(pdfs):
    pag=PdfReader(io.BytesIO(data)).pages[0]
    chrome=PdfReader(jpgs[i]).pages[0]
    sx=float(pag.mediabox.width)/float(chrome.mediabox.width)
    w.add_page(pag)
    for a in chrome.get("/Annots",[]):
        a=a.get_object(); r=[float(x)*sx for x in a["/Rect"]]
        from pypdf.annotations import Link
        w.add_annotation(page_number=len(w.pages)-1, annotation=Link(rect=r, url=a["/A"]["/URI"]))
w.write(R+"public/admin/docs/crunchitos-emprende.pdf")
r=PdfReader(R+"public/admin/docs/crunchitos-emprende.pdf")
for pg in r.pages: print(pg.mediabox, [a.get_object()["/A"]["/URI"] for a in pg.get("/Annots",[])])
