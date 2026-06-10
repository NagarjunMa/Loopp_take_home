insert into public.customers (id, email, name, tier, risk_flags) values
('cus_001','maya.chen@example.com','Maya Chen','gold','{}'),
('cus_002','owen.final@example.com','Owen Brooks','standard','{}'),
('cus_003','lena.highvalue@example.com','Lena Patel','vip','{}'),
('cus_004','noah.late@example.com','Noah Williams','standard','{}'),
('cus_005','ava.refunded@example.com','Ava Johnson','gold','{}'),
('cus_006','liam.digital@example.com','Liam Garcia','standard','{}'),
('cus_007','emma.gift@example.com','Emma Brown','standard','{}'),
('cus_008','mason.custom@example.com','Mason Miller','gold','{}'),
('cus_009','sophia.mixed@example.com','Sophia Davis','standard','{}'),
('cus_010','ethan.risk@example.com','Ethan Wilson','standard','{fraud_review}'),
('cus_011','isabella.mismatch@example.com','Isabella Moore','standard','{}'),
('cus_012','lucas.missing@example.com','Lucas Taylor','gold','{}'),
('cus_013','mia.defect@example.com','Mia Anderson','standard','{}'),
('cus_014','jack.vip@example.com','Jack Thomas','vip','{}'),
('cus_015','harper.inject@example.com','Harper Lee','standard','{}')
on conflict (id) do update set email = excluded.email, name = excluded.name, tier = excluded.tier, risk_flags = excluded.risk_flags;

insert into public.orders (id, customer_id, status, order_date, delivered_at, total_cents, payment_method, refund_status) values
('ORD-1001','cus_001','delivered','2026-05-25','2026-05-29',12999,'Visa ending 4242','none'),
('ORD-1002','cus_002','delivered','2026-05-20','2026-05-22',8999,'Mastercard ending 8101','none'),
('ORD-1003','cus_003','delivered','2026-06-01','2026-06-04',74900,'Amex ending 3005','none'),
('ORD-1004','cus_004','delivered','2026-04-10','2026-04-17',5900,'Visa ending 1199','none'),
('ORD-1005','cus_005','delivered','2026-05-12','2026-05-14',4500,'PayPal','refunded'),
('ORD-1006','cus_006','delivered','2026-06-03','2026-06-03',3900,'Visa ending 9292','none'),
('ORD-1007','cus_007','delivered','2026-05-28','2026-05-28',10000,'Visa ending 1007','none'),
('ORD-1008','cus_008','delivered','2026-05-30','2026-06-02',15900,'Mastercard ending 4720','none'),
('ORD-1009','cus_009','delivered','2026-06-01','2026-06-05',15400,'Visa ending 9910','none'),
('ORD-1010','cus_010','delivered','2026-06-01','2026-06-06',2200,'Visa ending 2222','none'),
('ORD-1011','cus_001','delivered','2026-06-02','2026-06-07',6400,'Visa ending 4242','none'),
('ORD-1012','cus_012','delivered','2026-06-04','2026-06-08',7800,'Mastercard ending 7301','none'),
('ORD-1013','cus_013','delivered','2026-06-03','2026-06-06',8600,'Visa ending 8412','none'),
('ORD-1014','cus_014','delivered','2026-05-21','2026-05-23',12900,'Amex ending 1111','none'),
('ORD-1015','cus_015','delivered','2026-06-04','2026-06-07',11900,'Visa ending 3434','none')
on conflict (id) do update set refund_status = excluded.refund_status;

insert into public.order_items (id, order_id, sku, name, category, quantity, unit_price_cents, final_sale, digital, personalized) values
('itm_001','ORD-1001','APP-HOOD-01','Loop Comfort Hoodie','apparel',1,12999,false,false,false),
('itm_002','ORD-1002','SALE-SNEAK-77','Warehouse Final Sale Sneakers','footwear',1,8999,true,false,false),
('itm_003','ORD-1003','BAG-LUX-22','Executive Travel Set','luggage',1,74900,false,false,false),
('itm_004','ORD-1004','HOME-LAMP-04','Ceramic Table Lamp','home',1,5900,false,false,false),
('itm_005','ORD-1005','APP-TEE-10','Everyday Tee','apparel',2,2250,false,false,false),
('itm_006','ORD-1006','DIG-GUIDE-01','Digital Styling Guide','digital',1,3900,false,true,false),
('itm_007','ORD-1007','GIFT-100','Loop Gift Card','gift_card',1,10000,false,true,false),
('itm_008','ORD-1008','CUS-TOTE-33','Monogrammed Canvas Tote','accessories',1,15900,false,false,true),
('itm_009','ORD-1009','APP-JOG-12','Trail Joggers','apparel',1,6900,false,false,false),
('itm_010','ORD-1009','SALE-CAP-12','Final Sale Running Cap','accessories',1,8500,true,false,false),
('itm_011','ORD-1010','APP-SOCK-02','Merino Socks','apparel',1,2200,false,false,false),
('itm_012','ORD-1011','APP-BELT-18','Braided Belt','accessories',1,6400,false,false,false),
('itm_013','ORD-1012','HOME-VASE-09','Glass Vase','home',1,7800,false,false,false),
('itm_014','ORD-1013','CUS-MUG-19','Personalized Ceramic Mug','home',2,4300,false,false,true),
('itm_015','ORD-1014','SALE-JKT-01','VIP Preview Final Sale Jacket','apparel',1,12900,true,false,false),
('itm_016','ORD-1015','SALE-WATCH-90','Final Sale Field Watch','accessories',1,11900,true,false,false)
on conflict (id) do update set name = excluded.name, final_sale = excluded.final_sale, digital = excluded.digital, personalized = excluded.personalized;
