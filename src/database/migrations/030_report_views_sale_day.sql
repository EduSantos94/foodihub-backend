-- "Últimos 30 dias" counts by the sale's Brasília day (today and the 29 days before), as the profit report and the
-- stores list do. It used to count by created_at, which is the import time for sales imported from history.
CREATE OR REPLACE VIEW vw_sales_by_status AS
SELECT
  s.store_id,
  s.status,
  COUNT(*) AS total_sales,
  SUM(s.total_amount) AS total_revenue,
  AVG(s.total_amount) AS avg_value
FROM sales s
WHERE s.sale_date >= ((NOW() AT TIME ZONE 'UTC') - INTERVAL '3 hours')::date - 29 + INTERVAL '3 hours'
GROUP BY s.store_id, s.status;

COMMENT ON VIEW vw_sales_by_status IS 'Sales summary by status in the last 30 days (Brasília sale day)';

CREATE OR REPLACE VIEW vw_top_products AS
SELECT
  p.store_id,
  p.id AS product_id,
  p.name,
  SUM(si.quantity) AS total_quantity,
  SUM(si.total_price) AS total_revenue,
  COUNT(DISTINCT si.sale_id) AS num_sales
FROM sale_items si
JOIN products p ON si.product_id = p.id
JOIN sales s ON si.sale_id = s.id
WHERE s.sale_date >= ((NOW() AT TIME ZONE 'UTC') - INTERVAL '3 hours')::date - 29 + INTERVAL '3 hours'
  AND s.status <> 'cancelled'
GROUP BY p.store_id, p.id, p.name
ORDER BY total_revenue DESC;

COMMENT ON VIEW vw_top_products IS 'Best selling products in the last 30 days by Brasília sale day (cancelled sales excluded)';
