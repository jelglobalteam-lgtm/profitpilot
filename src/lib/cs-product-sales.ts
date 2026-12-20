import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { Order } from "@/models/Order";
import { mergePaidOrderFilter } from "@/lib/order-financial-status";
import type { ProductSalesData } from "@/lib/cs-product-complaints";

/**
 * Unidades vendidas por nome de artigo, em todas as lojas do workspace (encomendas pagas e não
 * canceladas). Serve só para a taxa de reclamações do separador Produtos: uma agregação curta
 * sobre o índice workspaceId, sem pedidos à Shopify.
 */
export async function loadProductSales(workspaceId: string): Promise<ProductSalesData> {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(workspaceId);
  const match = mergePaidOrderFilter({ workspaceId: wid, cancelledAt: null });
  const [rows, first] = await Promise.all([
    Order.aggregate<{ _id: string; units: number }>([
      { $match: match },
      { $project: { lineItems: { title: 1, quantity: 1 } } },
      { $unwind: "$lineItems" },
      { $group: { _id: "$lineItems.title", units: { $sum: "$lineItems.quantity" } } },
    ]),
    Order.findOne(match).sort({ orderDate: 1 }).select("orderDate").lean<{ orderDate?: Date } | null>(),
  ]);
  return {
    products: rows.filter((r) => r._id && r.units > 0).map((r) => ({ title: r._id, units: r.units })),
    since: first?.orderDate ? new Date(first.orderDate).toISOString() : null,
  };
}
