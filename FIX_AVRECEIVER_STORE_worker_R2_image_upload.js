const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "*";
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
    "access-control-allow-headers": "Content-Type, Authorization",
    "access-control-max-age": "86400",
    "vary": "Origin"
  };
}

function json(data, status = 200, request) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...(request ? corsHeaders(request) : {}) }
  });
}

function fail(message, status = 400, request) {
  return json({ ok: false, error: message }, status, request);
}

function slugify(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function cleanText(value, max = 5000) {
  return String(value ?? "").trim().slice(0, max);
}

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function requireAdmin(request, env) {
  const expected = env.ADMIN_TOKEN;
  const header = request.headers.get("Authorization") || "";
  return Boolean(expected && header === `Bearer ${expected}`);
}

async function getSetting(db, key, fallback = "") {
  const row = await db.prepare(
    "SELECT setting_value FROM store_settings WHERE setting_key = ?"
  ).bind(key).first();
  return row?.setting_value ?? fallback;
}

async function publicSettings(db) {
  const rows = await db.prepare(
    "SELECT setting_key, setting_value FROM store_settings WHERE setting_key IN ('business_name','currency','payment_method','whatsapp_number','upi_id')"
  ).all();
  return Object.fromEntries((rows.results || []).map(r => [r.setting_key, r.setting_value]));
}

async function handle(request, env) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }

  if (!env.DB) return fail("D1 database binding DB is missing.", 500, request);

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const db = env.DB;

  try {
    if (request.method === "GET" && path === "/api/health") {
      const result = await db.prepare("SELECT 1 AS ok").first();
      return json({ ok: true, service: "FIX AVRECEIVER Parts Store API", database: result?.ok === 1 }, 200, request);
    }

    if (request.method === "GET" && path === "/api/store-settings") {
      return json({ ok: true, settings: await publicSettings(db) }, 200, request);
    }

    if (request.method === "GET" && path === "/api/categories") {
      const rows = await db.prepare(
        "SELECT id, name, description, sort_order FROM categories WHERE active = 1 ORDER BY sort_order ASC, name ASC"
      ).all();
      return json({ ok: true, categories: rows.results || [] }, 200, request);
    }

    if (request.method === "GET" && path === "/api/products") {
      const category = cleanText(url.searchParams.get("category"), 100);
      const search = cleanText(url.searchParams.get("q"), 100);
      const featured = url.searchParams.get("featured") === "1";
      let sql = `SELECT p.id, p.name, p.slug, p.category_id, c.name AS category_name,
        p.description, p.image_url, p.price_paise, p.stock_quantity, p.sku, p.featured
        FROM products p LEFT JOIN categories c ON c.id = p.category_id
        WHERE p.active = 1`;
      const values = [];
      if (category) {
        sql += " AND (c.name = ? OR CAST(p.category_id AS TEXT) = ?)";
        values.push(category, category);
      }
      if (search) {
        sql += " AND (p.name LIKE ? OR p.description LIKE ? OR p.sku LIKE ?)";
        const term = `%${search}%`;
        values.push(term, term, term);
      }
      if (featured) sql += " AND p.featured = 1";
      sql += " ORDER BY p.featured DESC, p.name ASC LIMIT 200";
      const rows = await db.prepare(sql).bind(...values).all();
      return json({ ok: true, products: rows.results || [] }, 200, request);
    }

    if (request.method === "GET" && path.startsWith("/api/products/")) {
      const slug = decodeURIComponent(path.slice("/api/products/".length));
      const product = await db.prepare(
        `SELECT p.id, p.name, p.slug, p.category_id, c.name AS category_name,
        p.description, p.image_url, p.price_paise, p.stock_quantity, p.sku, p.featured
        FROM products p LEFT JOIN categories c ON c.id = p.category_id
        WHERE p.active = 1 AND (p.slug = ? OR CAST(p.id AS TEXT) = ?) LIMIT 1`
      ).bind(slug, slug).first();
      return product ? json({ ok: true, product }, 200, request) : fail("Product not found.", 404, request);
    }

    if (request.method === "POST" && path === "/api/orders") {
      const body = await readBody(request);
      if (!body || !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 50) {
        return fail("Please provide at least one valid order item.", 400, request);
      }

      const customer = {
        name: cleanText(body.customer_name, 120),
        mobile: cleanText(body.mobile, 30),
        email: cleanText(body.email, 160),
        address: cleanText(body.address, 500),
        city: cleanText(body.city, 100),
        state: cleanText(body.state, 100),
        pincode: cleanText(body.pincode, 20)
      };
      if (!customer.name || !customer.mobile || !customer.address || !customer.city || !customer.state || !customer.pincode) {
        return fail("Name, mobile, address, city, state and PIN code are required.", 400, request);
      }

      const normalized = [];
      let total = 0;
      for (const item of body.items) {
        const productId = Number(item.product_id);
        const quantity = Number(item.quantity);
        if (!Number.isInteger(productId) || productId < 1 || !Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
          return fail("An order item has an invalid product or quantity.", 400, request);
        }
        const product = await db.prepare(
          "SELECT id, name, price_paise, stock_quantity, active FROM products WHERE id = ?"
        ).bind(productId).first();
        if (!product || product.active !== 1) return fail("One of the selected products is unavailable.", 409, request);
        if (product.stock_quantity < quantity) return fail(`Insufficient stock for ${product.name}.`, 409, request);
        const subtotal = product.price_paise * quantity;
        total += subtotal;
        normalized.push({ product_id: product.id, product_name: product.name, quantity, unit_price_paise: product.price_paise, subtotal_paise: subtotal });
      }

      const orderNumber = `FAV-${Date.now().toString().slice(-8)}`;
      const insertOrder = await db.prepare(
        `INSERT INTO orders
        (order_number, customer_name, mobile, email, address, city, state, pincode,
         total_paise, payment_method, payment_status, order_status, whatsapp_sent)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'UPI', 'pending', 'pending', 0)`
      ).bind(orderNumber, customer.name, customer.mobile, customer.email, customer.address,
        customer.city, customer.state, customer.pincode, total).run();

      const orderId = insertOrder.meta.last_row_id;
      const statements = normalized.map(item => db.prepare(
        `INSERT INTO order_items
        (order_id, product_id, product_name, quantity, unit_price_paise, subtotal_paise)
        VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(orderId, item.product_id, item.product_name, item.quantity, item.unit_price_paise, item.subtotal_paise));

      // Save order items, then reduce stock. The order record is kept for admin review.
      for (const statement of statements) await statement.run();
      for (const item of normalized) {
        await db.prepare(
          "UPDATE products SET stock_quantity = stock_quantity - ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND stock_quantity >= ?"
        ).bind(item.quantity, item.product_id, item.quantity).run();
      }

      const whatsappNumber = await getSetting(db, "whatsapp_number", "");
      const upiId = await getSetting(db, "upi_id", "");
      const businessName = await getSetting(db, "business_name", "FIX AVRECEIVER");
      const message = [
        `New parts order: ${orderNumber}`,
        `Customer: ${customer.name}`,
        `Mobile: ${customer.mobile}`,
        `Items: ${normalized.map(i => `${i.product_name} x ${i.quantity}`).join(", ")}`,
        `Total: INR ${(total / 100).toFixed(2)}`,
        `Payment: UPI - customer will share payment confirmation`,
        `Address: ${customer.address}, ${customer.city}, ${customer.state} - ${customer.pincode}`
      ].join("\n");
      const waUrl = whatsappNumber
        ? `https://wa.me/${whatsappNumber.replace(/\D/g, "")}?text=${encodeURIComponent(message)}`
        : "";
      return json({
        ok: true,
        order_id: orderId,
        order_number: orderNumber,
        total_paise: total,
        currency: "INR",
        payment_method: "UPI",
        upi_id: upiId,
        business_name: businessName,
        whatsapp_url: waUrl,
        message: "Order received. Please complete UPI payment and send the payment reference to the store."
      }, 201, request);
    }

    if (path.startsWith("/api/admin/")) {
      if (!requireAdmin(request, env)) return fail("Admin authentication required.", 401, request);

      if (request.method === "POST" && path === "/api/admin/product-images") {
        const bucket = env.PRODUCT_IMAGES;
        if (!bucket) return fail("R2 binding PRODUCT_IMAGES is missing on this Worker.", 500, request);

        let form;
        try {
          form = await request.formData();
        } catch {
          return fail("Upload must use multipart/form-data.", 400, request);
        }
        const file = form.get("file");
        if (!file || typeof file.arrayBuffer !== "function") {
          return fail("Choose an image file to upload.", 400, request);
        }
        if (file.size < 1 || file.size > 5 * 1024 * 1024) {
          return fail("Image must be larger than 0 bytes and no more than 5 MB.", 400, request);
        }

        const mime = String(file.type || "").toLowerCase();
        const extensions = {
          "image/jpeg": "jpg",
          "image/png": "png",
          "image/webp": "webp",
          "image/gif": "gif",
          "image/avif": "avif"
        };
        const extension = extensions[mime];
        if (!extension) {
          return fail("Unsupported image type. Use JPG, PNG, WebP, GIF or AVIF.", 415, request);
        }

        // Validate file signature instead of trusting the browser-provided MIME type.
        const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
        const ascii = (start, end) => String.fromCharCode(...head.slice(start, end));
        const isJpeg = mime === "image/jpeg" && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
        const isPng = mime === "image/png" && head.length >= 8 &&
          head[0] === 0x89 && ascii(1, 4) === "PNG" && head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a;
        const isWebp = mime === "image/webp" && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
        const isGif = mime === "image/gif" && ["GIF87a", "GIF89a"].includes(ascii(0, 6));
        const isAvif = mime === "image/avif" && ascii(4, 8) === "ftyp" && ["avif", "avis"].includes(ascii(8, 12));
        if (!(isJpeg || isPng || isWebp || isGif || isAvif)) {
          return fail("The uploaded file does not match its declared image format.", 415, request);
        }

        const key = `products/${crypto.randomUUID()}.${extension}`;
        await bucket.put(key, file.stream(), {
          httpMetadata: {
            contentType: mime,
            cacheControl: "public, max-age=31536000, immutable"
          },
          customMetadata: {
            originalName: cleanText(file.name, 180),
            uploadedBy: "store-admin"
          }
        });
        const publicBase = cleanText(env.PRODUCT_IMAGES_PUBLIC_URL, 500)
          .replace(/\/+$/, "") || "https://images.fixavreceiver.in";
        return json({ ok: true, key, image_url: `${publicBase}/${key}` }, 201, request);
      }

      if (request.method === "GET" && path === "/api/admin/orders") {
        const rows = await db.prepare(
          `SELECT o.*, (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS item_count
           FROM orders o ORDER BY o.created_at DESC LIMIT 300`
        ).all();
        return json({ ok: true, orders: rows.results || [] }, 200, request);
      }

      if (request.method === "GET" && path === "/api/admin/products") {
        const rows = await db.prepare(
          "SELECT * FROM products ORDER BY created_at DESC LIMIT 500"
        ).all();
        return json({ ok: true, products: rows.results || [] }, 200, request);
      }

      if (request.method === "POST" && path === "/api/admin/products") {
        const body = await readBody(request);
        const name = cleanText(body?.name, 180);
        const price = Number(body?.price_paise);
        const stock = Number(body?.stock_quantity ?? 0);
        if (!name || !Number.isInteger(price) || price < 0 || !Number.isInteger(stock) || stock < 0) {
          return fail("Product name, price_paise and stock_quantity are required and must be valid.", 400, request);
        }
        const slug = cleanText(body.slug, 180) || slugify(name);
        const result = await db.prepare(
          `INSERT INTO products
          (name, slug, category_id, description, image_url, price_paise, stock_quantity, sku, featured, active)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(name, slug, body.category_id ? Number(body.category_id) : null,
          cleanText(body.description, 5000), cleanText(body.image_url, 1000), price, stock,
          cleanText(body.sku, 100), body.featured ? 1 : 0, body.active === false ? 0 : 1).run();
        return json({ ok: true, product_id: result.meta.last_row_id }, 201, request);
      }

      if (request.method === "PUT" && path.startsWith("/api/admin/products/")) {
        const id = Number(path.split("/").pop());
        const body = await readBody(request);
        if (!Number.isInteger(id) || id < 1 || !body) return fail("Invalid product update.", 400, request);
        const existing = await db.prepare("SELECT * FROM products WHERE id = ?").bind(id).first();
        if (!existing) return fail("Product not found.", 404, request);
        const name = cleanText(body.name ?? existing.name, 180);
        const price = Number(body.price_paise ?? existing.price_paise);
        const stock = Number(body.stock_quantity ?? existing.stock_quantity);
        if (!name || !Number.isInteger(price) || price < 0 || !Number.isInteger(stock) || stock < 0) {
          return fail("Invalid product name, price or stock.", 400, request);
        }
        await db.prepare(
          `UPDATE products SET name=?, slug=?, category_id=?, description=?, image_url=?,
           price_paise=?, stock_quantity=?, sku=?, featured=?, active=?, updated_at=CURRENT_TIMESTAMP
           WHERE id=?`
        ).bind(name, cleanText(body.slug ?? existing.slug, 180) || slugify(name),
          body.category_id === undefined ? existing.category_id : (body.category_id ? Number(body.category_id) : null),
          cleanText(body.description ?? existing.description, 5000),
          cleanText(body.image_url ?? existing.image_url, 1000), price, stock,
          cleanText(body.sku ?? existing.sku, 100),
          body.featured === undefined ? existing.featured : (body.featured ? 1 : 0),
          body.active === undefined ? existing.active : (body.active ? 1 : 0), id).run();
        return json({ ok: true, product_id: id }, 200, request);
      }

      if (request.method === "PUT" && path.startsWith("/api/admin/orders/")) {
        const id = Number(path.split("/").pop());
        const body = await readBody(request);
        if (!Number.isInteger(id) || !body) return fail("Invalid order update.", 400, request);
        const paymentStatus = ["pending", "paid", "failed", "refunded"].includes(body.payment_status) ? body.payment_status : null;
        const orderStatus = ["pending", "confirmed", "packed", "shipped", "completed", "cancelled"].includes(body.order_status) ? body.order_status : null;
        if (!paymentStatus && !orderStatus) return fail("Provide a valid payment_status or order_status.", 400, request);
        await db.prepare(
          `UPDATE orders SET
           payment_status = COALESCE(?, payment_status),
           order_status = COALESCE(?, order_status),
           payment_reference = COALESCE(?, payment_reference)
           WHERE id = ?`
        ).bind(paymentStatus, orderStatus, body.payment_reference === undefined ? null : cleanText(body.payment_reference, 160), id).run();
        return json({ ok: true, order_id: id }, 200, request);
      }

      if (request.method === "PUT" && path === "/api/admin/settings") {
        const body = await readBody(request);
        if (!body || typeof body !== "object") return fail("Invalid settings.", 400, request);
        const allowed = ["business_name", "currency", "payment_method", "whatsapp_number", "upi_id"];
        for (const key of allowed) {
          if (body[key] !== undefined) {
            await db.prepare(
              "INSERT INTO store_settings (setting_key, setting_value) VALUES (?, ?) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value"
            ).bind(key, cleanText(body[key], 250)).run();
          }
        }
        return json({ ok: true }, 200, request);
      }
    }

    return fail("Route not found.", 404, request);
  } catch (error) {
    console.error("Store API error:", error);
    return fail("Server error. Check Worker logs for details.", 500, request);
  }
}

export default {
  async fetch(request, env, ctx) {
    return handle(request, env);
  }
};
