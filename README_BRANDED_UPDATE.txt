FIX AVRECEIVER STOREFRONT — BRANDED BUSINESS WEBSITE UPDATE

Files:
- index.html
- styles.css
- app.js
- fix-avreceiver-brand-banner.png

This update adds About, Services, Repair Gallery placeholders, YouTube channel promotion,
customer feedback links, and Contact sections while preserving the existing parts catalogue,
cart, checkout, admin panel and Cloudflare Worker API configuration.

IMPORTANT:
1. Keep a backup of the current repository before uploading.
2. Upload all four files to the ROOT of the existing fix-avreceiver-storefront GitHub repository.
3. Replace the existing index.html, styles.css and app.js with these updated versions.
4. Add fix-avreceiver-brand-banner.png to the same root folder.
5. Commit the changes. Cloudflare Pages should deploy from the connected GitHub repository.
6. Test the public catalogue, cart and WhatsApp order flow after deployment.

Gallery images are placeholders until the owner supplies real workshop and repair photographs.
No customer reviews or video titles have been fabricated. The YouTube section links to:
https://www.youtube.com/@fixavreceiver

The WhatsApp contact button uses the public whatsapp_number setting returned by the existing store API.
Do not add the private ADMIN_TOKEN to any frontend file.


R2 PRODUCT IMAGE UPLOAD
-----------------------
This branded version also includes the product image picker and upload-to-R2 control.
1. Deploy the updated storefront files (index.html, app.js, styles.css) to Cloudflare Pages.
2. Deploy the updated Store API Worker source supplied separately.
3. Add Worker R2 binding PRODUCT_IMAGES -> fix-avreceiver-images.
4. Optional Worker variable PRODUCT_IMAGES_PUBLIC_URL = https://images.fixavreceiver.in
   (the Worker defaults to this public domain if omitted).
5. Keep ADMIN_TOKEN as a Worker secret; never place it in storefront files.
6. In Admin > Products, select an image, click Upload image to R2, then Save product.

Images: JPEG, PNG, WebP, GIF, AVIF; maximum 5 MB.
