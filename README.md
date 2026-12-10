# OpenWoo Webapp & iOS PWA

Zero-dependency static web application and installable iOS Safari PWA for managing WooCommerce stores through the **OpenWoo Companion** WordPress plugin (`/wp-json/openwoo/v1/*`).

## Features

- Multi-store connection management (HTTPS URL + WooCommerce REST API key, WordPress Application Password, or Pairing JSON/QR)
- Revocable Bearer session tokens (consumer secrets are exchanged on login and never stored in `localStorage`)
- **Dashboard**: Gross sales, order count, pending fulfillment, low stock, status breakdown, recent orders
- **Orders**: Search, status filters, pagination, status updates, private notes, and 1D/2D camera shipping label barcode scanning (`html5-qrcode`) saving ShipStation-compatible `_tracking_number` / `_tracking_carrier` / `_tracking_date` metadata
- **Products**: Search, pagination, product & variable-product variation price/stock editing
- **Customers**: Search, pagination, billing/shipping address and lifetime spend detail
- **iOS PWA**: `manifest.json`, app-shell `sw.js` (never caches `/wp-json/`), `apple-mobile-web-app-capable`, safe-area insets

## Local Development & Deployment

Run all commands from the repository root:

```sh
npm test        # Run Node unit tests
npm run dev     # Serve locally at http://127.0.0.1:8080
npm run build   # Output static bundle to dist/ for cPanel / CDN / static hosting
```

## Install on iPhone (iOS PWA)

1. Host `dist/` over HTTPS and add its origin to **WooCommerce → OpenWoo Companion → Allowed Webapp Origins (CORS)**.
2. Open the HTTPS site’s `/app` page in Safari on iPhone.
3. Tap **Share → Add to Home Screen → Add**.
4. Launch from the Home Screen for full-screen standalone mode and rear-camera barcode scanning.

## Public site and setup

The homepage links to `/setup`, where the guide builds WP Admin links from
the merchant’s WordPress site address. The app runs at `/app`. The public FAQ
lives at `/about`. When moving to a custom domain, update the canonical URLs,
sitemap, and Companion’s allowed origins.

The homepage lists the installable PWA and the upcoming Android app. When the
native iPhone and iPad app is publicly available, set `OPENWOO_APP_STORE_URL`
to its HTTPS apps.apple.com product URL (without tracking parameters) and
rebuild. Leaving the setting empty omits the native download and Apple’s badge.

## Pair with a WordPress store

The store must serve the WordPress REST API over HTTPS at `/wp-json/`. If
WordPress uses Plain permalinks, choose a different structure under
**Settings → Permalinks** before pairing.

In WordPress, open **WooCommerce → OpenWoo Companion** and choose **Generate
pairing QR**. In the PWA, open **Scan QR code** on the connection screen, scan the
plugin's QR, and confirm the store URL before selecting **Connect store**.
When WordPress and OpenWoo are on the same device, copy the pairing JSON and
paste it under **Pairing JSON** instead.

## Switch between saved stores

Open **Stores** and choose **Add store** to connect another storefront. Use
**Use store** to switch profiles. If a session expires, selecting that store
prefills its saved URL and name so you can reconnect it or choose another store.
Removing a profile signs out its session when the store is reachable.

## Languages

OpenWoo starts with the first supported browser language. Use the globe in the
header to choose another language or return to **Device language**. The menu
shows a two-letter country code and the language’s own name.

Arabic and Persian use a right-to-left layout. Currency and dates use the
selected locale while amounts stay in the store's currency. For price edits,
enter the decimal separator for your language and omit grouping separators.

The PWA includes 33 languages, including Czech and Romanian. Browser preferences
such as `no-NO` use the Norwegian Bokmål catalog.

To add a language, copy `js/locales/en.json` into a locale file named for its
BCP 47 code, translate every message, and keep interpolation fields such as
`{count}` intact. Register the language, its display name, and its country code
in `js/i18n.js`, add its catalog to the service worker's precache, and run
`npm test`.

## Product analytics

Analytics is off by default. To enable a provider, set its public build variables for your own project and rebuild.

| Build variable | Value |
| --- | --- |
| `OPENWOO_POSTHOG_TOKEN` | PostHog public project token starting with `phc_` |
| `OPENWOO_POSTHOG_REGION` | `us` (default) or `eu`, matching the project |
| `OPENWOO_CLARITY_ID` | Clarity web project ID. |
| `OPENWOO_GTM_ID` | GTM web container ID. |
| `OPENWOO_GA4_ID` | GA4 web stream measurement ID starting with `G-`. Used for direct GA4 only when GTM is disabled. |

Analytics runs after opt-in. PostHog receives fixed event names for opens and store connection outcomes with a per-tab visit ID. GTM, direct GA4, and Clarity load only on public information pages with clean URLs. The store workspace and setup guide stay outside that scope. Configure and publish the GA4 web tag in the GTM container. Keep its tags limited to analytics, and disable enhanced measurement of forms and outbound clicks in the GA4 web stream. Confirm consent, traffic and replay scope in the provider dashboards after deployment.

### Camera decoder

The bundled html5-qrcode decoder keeps its standard scan region overlay.
OpenWoo's patch samples the guide at the camera's pixel resolution. The canvas
is capped at 960 × 480 for pairing QR codes and 1920 × 480 for shipping labels,
where extra horizontal pixels help preserve narrow bars. The shipping camera
requests 1920 × 1080 as a preference and can use smaller streams. Carry the
`scanCanvasWidth` and `foreverScan` changes forward when replacing the bundled library.

**Scan label image** reads barcodes from a locally selected image. The file
decoder searches across the image and limits its canvas to 12 megapixels
plus a quiet border. The image stays in the browser.

## Self-hosting and support

Use Node.js 22. Run `npm test` and `npm run build`, then serve the contents of
`dist/` from the root of an HTTPS origin. The host must serve the directory
index for `/app`, `/setup`, `/about`, `/privacy` and `/support`. On Vercel
the included rewrites handle these paths. Add that exact origin to the
Companion allowlist on each store. Analytics works with your own projects
when you supply their settings and the visitor opts in.

[Third-party notices and decoder source](js/vendor/THIRD-PARTY.txt).
For OpenWoo support, email openwoo@protonmail.com.

## License

Tsuga Digital Inc. licenses its original software contributions under [Apache-2.0](LICENSE). See [NOTICE](NOTICE) and the [third-party notices](js/vendor/THIRD-PARTY.txt) for bundled components and artwork.
