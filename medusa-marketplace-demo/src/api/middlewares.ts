import { defineMiddlewares } from "@medusajs/framework/http"
import { dedupProductHandle } from "./middleware/dedup-product-handle"

export default defineMiddlewares({
  routes: [
    {
      matcher: "/admin/products",
      method: "POST",
      middlewares: [dedupProductHandle],
    },
  ],
})
