-- Parchi BigQuery Analytics Schema & Burn-Rate Velocity View
-- Dataset: parchi_analytics

CREATE SCHEMA IF NOT EXISTS `parchi_analytics`
OPTIONS (
  location = 'asia-south1',
  description = 'Parchi kirana store daily sales and SKU burn-rate analytics'
);

CREATE TABLE IF NOT EXISTS `parchi_analytics.sales_daily` (
  shop_id STRING NOT NULL,
  sale_date DATE NOT NULL,
  sku_id STRING NOT NULL,
  sku_name STRING NOT NULL,
  qty_sold FLOAT64 NOT NULL,
  revenue_inr FLOAT64 NOT NULL
)
PARTITION BY sale_date
CLUSTER BY shop_id, sku_id;

CREATE OR REPLACE VIEW `parchi_analytics.v_sku_burn_rate` AS
WITH burn_agg AS (
  SELECT
    shop_id,
    sku_id,
    sku_name,
    SUM(
      IF(sale_date >= DATE_SUB(CURRENT_DATE(), INTERVAL 7 DAY), qty_sold, 0.0)
    ) / 7.0 AS avg_7d_burn,
    SUM(
      IF(sale_date >= DATE_SUB(CURRENT_DATE(), INTERVAL 30 DAY), qty_sold, 0.0)
    ) / 30.0 AS avg_30d_burn
  FROM `parchi_analytics.sales_daily`
  WHERE sale_date >= DATE_SUB(CURRENT_DATE(), INTERVAL 30 DAY)
  GROUP BY shop_id, sku_id, sku_name
)
SELECT
  shop_id,
  sku_id,
  sku_name,
  ROUND(avg_7d_burn, 3) AS avg_7d_burn,
  ROUND(avg_30d_burn, 3) AS avg_30d_burn,
  ROUND(COALESCE(SAFE_DIVIDE(avg_7d_burn, avg_30d_burn), 1.0), 3) AS acceleration_ratio
FROM burn_agg;
