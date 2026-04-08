import type {
  MedusaRequest,
  MedusaResponse,
  MedusaNextFunction,
} from "@medusajs/framework/http"
import { Modules, ContainerRegistrationKeys } from "@medusajs/framework/utils"

/**
 * Middleware that prevents product handle collisions in a multi-vendor
 * marketplace by prepending the vendor's store name to the product handle.
 *
 * Without this, two vendors creating a product with the same title
 * (e.g. "Sample Product") would generate the same handle ("sample-product")
 * and the second insert would fail on the unique constraint.
 *
 * Strategy:
 *   1. Resolve the logged-in user's store via the user→store link.
 *   2. Build a candidate handle: `{store-slug}-{product-slug}`.
 *   3. If that candidate already exists (same vendor, duplicate title),
 *      append an incrementing numeric suffix (`-2`, `-3`, …).
 *   4. Inject the final handle into `req.body` so the downstream
 *      createProductsWorkflow receives a guaranteed-unique value.
 *
 * Fixes: https://github.com/Tech-Labi/medusa2-marketplace-demo/issues/15
 */
export async function dedupProductHandle(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  try {
    const body = req.body as Record<string, unknown> | undefined
    if (!body?.title) {
      return next()
    }

    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as any

    // ── 1. Resolve the logged-in user's store ──────────────────────────
    const loggedInUser = req.scope.resolve("loggedInUser") as
      | { id: string }
      | undefined

    if (!loggedInUser?.id) {
      // No authenticated vendor context — let Medusa handle it normally.
      return next()
    }

    const { data: userStoreLinks } = await query.graph({
      entity: "user_store",
      fields: ["store_id"],
      filters: { user_id: loggedInUser.id },
    })

    if (!userStoreLinks?.length) {
      return next()
    }

    const storeId: string = userStoreLinks[0].store_id

    const { data: stores } = await query.graph({
      entity: "store",
      fields: ["id", "name"],
      filters: { id: storeId },
    })

    if (!stores?.length || !stores[0].name) {
      return next()
    }

    const storeName: string = stores[0].name

    // ── 2. Build candidate handle ──────────────────────────────────────
    const storeSlug = toSlug(storeName)
    const productSlug = body.handle
      ? toSlug(body.handle as string)
      : toSlug(body.title as string)

    let candidate = `${storeSlug}-${productSlug}`

    // ── 3. Ensure uniqueness (append suffix if needed) ─────────────────
    const productModule = req.scope.resolve(Modules.PRODUCT) as any

    let suffix = 1
    while (await handleExists(productModule, candidate)) {
      suffix++
      candidate = `${storeSlug}-${productSlug}-${suffix}`
    }

    // ── 4. Inject the unique handle into the request ───────────────────
    body.handle = candidate
  } catch (error) {
    // If anything goes wrong (e.g. loggedInUser not registered for
    // super-admin), fall through and let Medusa use its default logic.
    console.warn("[dedup-product-handle] Skipping:", (error as Error).message)
  }

  return next()
}

// ── Helpers ──────────────────────────────────────────────────────────────

/**
 * Convert a string to a URL-safe slug.
 * Mirrors Medusa's internal toHandle() behaviour.
 */
function toSlug(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip accents
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-") // non-alphanum → hyphen
    .replace(/^-+|-+$/g, "") // trim leading/trailing hyphens
}

/**
 * Check whether a product with the given handle already exists
 * (excluding soft-deleted rows, which Medusa filters out by default).
 */
async function handleExists(
  productModule: any,
  handle: string
): Promise<boolean> {
  const [products] = await productModule.listAndCountProducts(
    { handle },
    { take: 1, select: ["id"] }
  )
  return products.length > 0
}
