package main

import (
	"encoding/json"
	"net/http"
	"time"
)

func (s *server) reports(w http.ResponseWriter, r *http.Request, _ user) {
	ctx := r.Context()
	from, to := r.URL.Query().Get("from"), r.URL.Query().Get("to")
	start, errStart := time.Parse(time.DateOnly, from)
	end, errEnd := time.Parse(time.DateOnly, to)
	if errStart != nil || errEnd != nil || end.Before(start) || start.Year() < 1 || end.Year() > 9998 {
		fail(w, 400, "Укажите начало и конец периода")
		return
	}
	var data []byte
	err := s.db.QueryRowContext(ctx, `WITH bounds AS (
 SELECT timezone, $1::date::timestamp AT TIME ZONE timezone AS start_at,
 ($2::date+1)::timestamp AT TIME ZONE timezone AS end_at FROM shop
 ), turnover AS (
 SELECT total-bonus_spent*100 AS cash,cost,1 AS checks FROM sales,bounds
 WHERE created_at>=start_at AND created_at<end_at
 UNION ALL
 SELECT delta+coalesce((details->>'bonus_restored')::bigint,0)*100,
 -coalesce((details->>'returned_cost')::bigint,0) + coalesce((
 SELECT sum((line->>'cost')::bigint) FROM jsonb_array_elements(coalesce(details->'added','[]')) line),0),0
 FROM sale_events,bounds WHERE kind IN ('return','adjustment') AND created_at>=start_at AND created_at<end_at
 ), metric AS (
 SELECT coalesce(sum(cash),0) AS revenue,coalesce(sum(cash-cost),0) AS profit,coalesce(sum(checks),0) AS checks FROM turnover
 ), lots AS (
 SELECT b.id,p.name,p.id AS product_id,b.remaining,l.cost,r.reference,r.received
 FROM batches b JOIN products p ON p.id=b.product_id
 JOIN receipts r ON r.id=b.receipt_id JOIN receipt_lines l ON l.receipt_id=b.receipt_id AND l.product_id=b.product_id
 ), product_totals AS (
 SELECT p.id,p.name,coalesce(sum(l.remaining),0) AS remaining FROM products p LEFT JOIN lots l ON l.product_id=p.id GROUP BY p.id
 ), losses AS (
 SELECT p.name,m.reason,-m.quantity AS quantity,-m.quantity*l.cost AS cost
 FROM stock_movements m JOIN batches b ON b.id=m.batch_id JOIN products p ON p.id=b.product_id
 JOIN receipt_lines l ON l.receipt_id=b.receipt_id AND l.product_id=b.product_id,bounds
 WHERE m.reason IN ('wilt','spoilage','damage','shortage','other','bouquet_loss','inventory_shortage') AND m.quantity<0
 AND m.created_at>=start_at AND m.created_at<end_at
 UNION ALL
 SELECT b.name,m.reason,-m.quantity,-m.quantity*b.cost FROM bouquet_movements m
 JOIN bouquets b ON b.id=m.bouquet_id,bounds
 WHERE m.reason='bouquet_loss' AND m.quantity<0 AND m.created_at>=start_at AND m.created_at<end_at
 ), loss_totals AS (
 SELECT name,reason,sum(quantity) AS quantity,sum(cost) AS cost FROM losses GROUP BY name,reason
 )
 SELECT jsonb_build_object('from',$1::date::text,'to',$2::date::text,'timezone',timezone,
 'revenue',revenue,'profit',profit,'checks',checks,
 'average',CASE WHEN checks>0 THEN round(revenue/checks) END,
 'products',(SELECT coalesce(jsonb_agg(product_totals ORDER BY name,id),'[]') FROM product_totals),
 'batches',(SELECT coalesce(jsonb_agg(lots ORDER BY name,received,id),'[]') FROM lots),
 'bouquets',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'cost',cost) ORDER BY id),'[]') FROM bouquets WHERE status='display'),
 'writeoffs',(SELECT coalesce(jsonb_agg(loss_totals ORDER BY name,reason),'[]') FROM loss_totals)) FROM metric,bounds`, from, to).Scan(&data)
	if err != nil {
		internal(w, err)
		return
	}
	reply(w, 200, json.RawMessage(data))
}
