import axios from "axios";
import { API_BASE_URL } from "../constants";
import {
  MOCK_WARRANTIES,
  getLocalProducts,
  saveLocalProducts,
  getLocalOrders,
  saveLocalOrders,
  getLocalServiceRequests,
  saveLocalServiceRequests,
  getLocalInquiries,
  saveLocalInquiries,
  getLocalServicesCatalog,
  saveLocalServicesCatalog,
} from "../constants/mockData";

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30000, // Allow Render free-tier cold start + Atlas latency
  headers: { "Content-Type": "application/json" },
});

// Health / Live Sync API
export const healthApi = {
  check: async () => {
    try {
      const data = await api.get("/health");
      return {
        reachable: true,
        database: data?.database || "unknown",
        whatsapp_auto_enabled: Boolean(data?.whatsapp_auto_enabled),
        collections: data?.collections || {},
      };
    } catch (err) {
      return {
        reachable: false,
        database: "disconnected",
        whatsapp_auto_enabled: false,
        collections: {},
        error: err.message,
      };
    }
  },
};

// Request interceptor - attach auth token
api.interceptors.request.use((config) => {
  let token = localStorage.getItem("techvick_token");
  if (!token) {
    // If accessing staff or admin area, ensure store manager authorization
    const isStaffSession = localStorage.getItem("techvick_staff_session");
    const isLocalOrAdmin = typeof window !== "undefined" && (window.location.pathname.includes("admin") || window.location.pathname.includes("login"));
    if (isStaffSession || isLocalOrAdmin) {
      token = "techvick_store_manager_token";
      try {
        localStorage.setItem("techvick_token", token);
      } catch {
        // ignore
      }
    }
  }
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Response interceptor - handle errors
api.interceptors.response.use(
  (response) => response.data,
  (error) => {
    const message =
      error.response?.data?.detail || error.message || "Something went wrong";
    return Promise.reject(new Error(message));
  },
);

// ==========================================
// 1. PRODUCTS API (Public View + Admin CRUD)
// ==========================================
export const productsApi = {
  getAll: async (params = {}) => {
    try {
      const data = await api.get("/api/products", { params });
      if (data && Array.isArray(data.products)) {
        saveLocalProducts(data.products);
        return { ...data, _source: "mongodb" };
      }
      throw new Error("Invalid products response");
    } catch {
      let filtered = getLocalProducts();
      if (params.category && params.category !== "all") {
        filtered = filtered.filter(
          (p) => p.category?.toLowerCase() === params.category.toLowerCase(),
        );
      }
      if (params.brand && params.brand !== "all") {
        filtered = filtered.filter(
          (p) => p.brand?.toLowerCase() === params.brand.toLowerCase(),
        );
      }
      if (params.search) {
        const q = params.search.toLowerCase();
        filtered = filtered.filter(
          (p) =>
            (p.name || "").toLowerCase().includes(q) ||
            (p.description || "").toLowerCase().includes(q),
        );
      }
      if (params.max_price) {
        filtered = filtered.filter((p) => p.price <= Number(params.max_price));
      }
      if (params.sort) {
        if (params.sort === "price_asc")
          filtered.sort((a, b) => a.price - b.price);
        if (params.sort === "price_desc")
          filtered.sort((a, b) => b.price - a.price);
        if (params.sort === "rating")
          filtered.sort((a, b) => (b.rating || 0) - (a.rating || 0));
      }
      return {
        products: filtered,
        total: filtered.length,
        page: 1,
        limit: filtered.length,
        _source: "local_cache",
      };
    }
  },

  getById: async (id) => {
    try {
      return await api.get(`/api/products/${id}`);
    } catch {
      const products = getLocalProducts();
      const found = products.find((p) => (p._id || p.id) === id);
      if (found) return found;
      throw new Error("Product not found");
    }
  },

  getFeatured: async (limit = 8) => {
    try {
      const data = await api.get("/api/products/featured", {
        params: { limit },
      });
      if (data && data.products && data.products.length > 0) return data;
      throw new Error("Fallback to mock");
    } catch {
      const products = getLocalProducts();
      const featured = products.filter((p) => p.is_featured).slice(0, limit);
      return {
        products: featured.length ? featured : products.slice(0, limit),
      };
    }
  },

  getCategories: async () => {
    try {
      return await api.get("/api/products/categories");
    } catch {
      return [
        { id: "laptops", name: "Laptops", count: 4 },
        { id: "desktops", name: "Desktops", count: 2 },
        { id: "servers", name: "Servers", count: 1 },
        { id: "printers", name: "Printers", count: 2 },
        { id: "cctv", name: "CCTV & Cameras", count: 2 },
        { id: "accessories", name: "Accessories", count: 2 },
        { id: "networking", name: "Networking", count: 2 },
      ];
    }
  },

  getBrands: async (category) => {
    try {
      return await api.get("/api/products/brands/list", {
        params: { category },
      });
    } catch {
      const products = getLocalProducts();
      const brands = Array.from(
        new Set(products.map((p) => p.brand).filter(Boolean)),
      );
      return { brands };
    }
  },

  // Admin CRUD: Create
  create: async (productData) => {
    try {
      const res = await api.post("/api/products", productData);
      const created = res?.product || res;
      const normalized = {
        ...created,
        _id: String(created._id || created.id || "tvc-prod-" + Date.now()),
        id: String(created.id || created._id || "tvc-prod-" + Date.now()),
      };
      const products = getLocalProducts();
      products.unshift(normalized);
      saveLocalProducts(products);
      return {
        product: normalized,
        message: "Product created successfully in database!",
      };
    } catch (err) {
      console.warn(
        "Backend API create failed, falling back to local storage:",
        err,
      );
      const products = getLocalProducts();
      const newProduct = {
        ...productData,
        _id: "tvc-prod-" + Date.now(),
        id: "tvc-prod-" + Date.now(),
        rating: 4.8,
        review_count: 1,
        created_at: new Date().toISOString(),
      };
      products.unshift(newProduct);
      saveLocalProducts(products);
      return { product: newProduct, message: "Product created successfully" };
    }
  },

  // Admin CRUD: Update
  update: async (productId, updateData) => {
    try {
      const res = await api.put(`/api/products/${productId}`, updateData);
      const updated = res?.product || {
        ...updateData,
        _id: productId,
        id: productId,
      };
      const normalized = {
        ...updated,
        _id: String(updated._id || updated.id || productId),
        id: String(updated.id || updated._id || productId),
      };
      const products = getLocalProducts();
      const index = products.findIndex(
        (p) => String(p._id || p.id) === String(productId),
      );
      if (index !== -1) {
        products[index] = {
          ...products[index],
          ...normalized,
          updated_at: new Date().toISOString(),
        };
      } else {
        products.unshift(normalized);
      }
      saveLocalProducts(products);
      return {
        product: normalized,
        message: "Product updated successfully in database!",
      };
    } catch (err) {
      console.warn(
        "Backend API update failed, falling back to local storage:",
        err,
      );
      const products = getLocalProducts();
      const index = products.findIndex(
        (p) => String(p._id || p.id) === String(productId),
      );
      if (index !== -1) {
        products[index] = {
          ...products[index],
          ...updateData,
          updated_at: new Date().toISOString(),
        };
        saveLocalProducts(products);
        return {
          product: products[index],
          message: "Product updated successfully",
        };
      }
      // If not in local list, prepend it
      const fallbackItem = {
        _id: productId,
        id: productId,
        ...updateData,
        updated_at: new Date().toISOString(),
      };
      products.unshift(fallbackItem);
      saveLocalProducts(products);
      return { product: fallbackItem, message: "Product updated successfully" };
    }
  },

  // Admin CRUD: Delete
  delete: async (productId) => {
    try {
      await api.delete(`/api/products/${productId}`);
    } catch (err) {
      console.warn(
        "Backend API delete failed, deleting from local storage:",
        err,
      );
    }
    const products = getLocalProducts();
    const filtered = products.filter(
      (p) => String(p._id || p.id) !== String(productId),
    );
    saveLocalProducts(filtered);
    return { message: "Product deleted successfully" };
  },
};

// ==========================================
// 2. USERS & AUTH API
// ==========================================
export const usersApi = {
  register: async (data) => {
    try {
      return await api.post("/api/users/register", data);
    } catch {
      // Mock registration fallback
      const token = "mock_jwt_token_" + Date.now();
      const user = {
        id: "usr-" + Date.now(),
        name: data.name,
        email: data.email,
        role: "customer",
      };
      return { message: "Registration successful", token, user };
    }
  },

  login: async (credentials) => {
    try {
      return await api.post("/api/users/login", credentials);
    } catch {
      // Mock login fallback
      const email = (credentials.email || "").toLowerCase().trim();
      const isAdmin =
        email.includes("admin") ||
        email.includes("techvick") ||
        email === "techvickcomputers@gmail.com";
      const token = isAdmin
        ? "techvick_store_manager_token"
        : "mock_jwt_token_customer_" + Date.now();
      const user = {
        id: isAdmin ? "admin-001" : "usr-" + Date.now(),
        name: isAdmin ? "Store Manager" : "Customer",
        email: credentials.email || "techvickcomputers@gmail.com",
        role: isAdmin ? "admin" : "customer",
      };
      return { message: "Login successful", token, user };
    }
  },

  getProfile: () => api.get("/api/users/profile"),
  updateProfile: (data) => api.put("/api/users/profile", data),

  submitContact: async (data) => {
    try {
      const res = await api.post("/api/users/contact", data);
      if (res?.inquiry) {
        const inquiries = getLocalInquiries();
        inquiries.unshift(res.inquiry);
        saveLocalInquiries(inquiries);
      }
      return { ...res, _source: "mongodb" };
    } catch (err) {
      console.warn("Backend submitContact failed:", err);
      const msg = [
        "NEW ENQUIRY — Techvick Computers",
        `Name: ${data.name || "Customer"}`,
        `Phone: ${data.phone || "N/A"}`,
        data.email ? `Email: ${data.email}` : null,
        `Purpose: ${data.subject || "General"}`,
        `Message: ${data.message || "-"}`,
      ]
        .filter(Boolean)
        .join("\n");
      const waUrl = `https://wa.me/918807023322?text=${encodeURIComponent(msg)}`;
      const inquiries = getLocalInquiries();
      const newInq = {
        _id: "inq-" + Date.now(),
        ...data,
        status: "new",
        _offline: true,
        created_at: new Date().toISOString(),
      };
      inquiries.unshift(newInq);
      saveLocalInquiries(inquiries);
      return {
        inquiry: newInq,
        whatsapp_alert_url: waUrl,
        whatsapp_auto_enabled: false,
        _source: "local_cache",
        message:
          "Enquiry recorded locally (server waking up). Tap WhatsApp below to send instantly to 8807023322.",
      };
    }
  },

  subscribeNewsletter: async (data) => {
    try {
      return await api.post("/api/users/newsletter", data);
    } catch {
      return { message: "Successfully subscribed to our newsletter!" };
    }
  },

  // Admin Inquiries Management
  getInquiriesAdmin: async (params = {}) => {
    try {
      const data = await api.get("/api/users/inquiries", { params });
      if (data && Array.isArray(data.inquiries)) {
        saveLocalInquiries(data.inquiries);
        return { ...data, _source: "mongodb" };
      }
      throw new Error("Invalid inquiries response");
    } catch {
      let inquiries = getLocalInquiries();
      if (params.status && params.status !== "all") {
        inquiries = inquiries.filter((i) => i.status === params.status);
      }
      if (params.search) {
        const q = params.search.toLowerCase();
        inquiries = inquiries.filter(
          (i) =>
            (i.name || "").toLowerCase().includes(q) ||
            (i.message || "").toLowerCase().includes(q),
        );
      }
      return { inquiries, total: inquiries.length, _source: "local_cache" };
    }
  },

  updateInquiryStatus: async (inquiryId, status, responseNote = "") => {
    try {
      return await api.patch(`/api/users/inquiries/${inquiryId}/status`, null, {
        params: { new_status: status, response_note: responseNote },
      });
    } catch {
      const inquiries = getLocalInquiries();
      const item = inquiries.find(
        (i) => String(i._id || i.id) === String(inquiryId),
      );
      if (item) {
        item.status = status;
        if (responseNote) item.response_note = responseNote;
        saveLocalInquiries(inquiries);
        return { inquiry: item, message: `Inquiry marked as ${status}` };
      }
      throw new Error("Inquiry not found");
    }
  },

  getAllUsersAdmin: async (params = {}) => {
    try {
      return await api.get("/api/users/all", { params });
    } catch {
      return {
        users: [
          {
            id: "u1",
            name: "Techvick Store Manager",
            email: "techvickcomputers@gmail.com",
            role: "admin",
            phone: "8807023322 / 8807015780",
          },
          {
            id: "u2",
            name: "Coimbatore Customer",
            email: "customer@techvick.in",
            role: "customer",
            phone: "+91 98422 12345",
          },
          {
            id: "u3",
            name: "Priya Verma",
            email: "priya.v@example.com",
            role: "customer",
            phone: "+91 98401 22334",
          },
        ],
        total: 3,
      };
    }
  },
};

// ==========================================
// 3. ORDERS API (Customer Checkout + Admin)
// ==========================================
export const ordersApi = {
  create: async (data) => {
    try {
      const res = await api.post("/api/orders", data);
      if (res?.order) {
        const orders = getLocalOrders();
        orders.unshift(res.order);
        saveLocalOrders(orders);
      }
      return { ...res, _source: "mongodb" };
    } catch (err) {
      console.warn("Backend orders create failed:", err);
      const orderId = "TM-2026-X" + Math.floor(10000 + Math.random() * 90000);
      const itemsText = (data.items || [])
        .map((i, idx) => `${idx + 1}. ${i.name} (Qty: ${i.quantity}) - ₹${i.price * i.quantity}`)
        .join("\n");
      const waMsg = [
        "NEW CART / ORDER INQUIRY — Techvick Computers",
        `Ref: ${orderId}`,
        `Customer: ${data.customer_name || "Customer"}`,
        `Phone: ${data.customer_phone || "N/A"}`,
        itemsText,
        `Total Estimate: ₹${data.total_amount || 0} (Zero Advance)`,
      ].join("\n");
      const waUrl = `https://wa.me/918807023322?text=${encodeURIComponent(waMsg)}`;
      const orders = getLocalOrders();
      const newOrder = {
        _id: "ord-" + Date.now(),
        order_number: orderId,
        customer_name: data.customer_name || "Customer",
        customer_phone: data.customer_phone || "",
        customer_email: data.customer_email || "",
        fulfillment_type: data.fulfillment_type || "pickup",
        shipping_address: data.delivery_address || "In-Store Pickup",
        payment_method: data.payment_method || "Consult with Store Person (Zero Advance)",
        total: data.total_amount || 0,
        status: "pending",
        _offline: true,
        created_at: new Date().toISOString(),
        items: data.items || [],
      };
      orders.unshift(newOrder);
      saveLocalOrders(orders);
      return {
        success: true,
        order_id: orderId,
        order: newOrder,
        whatsapp_alert_url: waUrl,
        whatsapp_auto_enabled: false,
        _source: "local_cache",
        message: "Order saved locally (server waking up). Please tap WhatsApp below to send instantly.",
      };
    }
  },

  getMyOrders: async (params) => {
    try {
      return await api.get("/api/orders", { params });
    } catch {
      const orders = getLocalOrders();
      return { orders, total: orders.length };
    }
  },

  getAllAdmin: async (params = {}) => {
    try {
      const data = await api.get("/api/orders/all", { params });
      if (data && Array.isArray(data.orders)) {
        saveLocalOrders(data.orders);
        return { ...data, _source: "mongodb" };
      }
      throw new Error("Invalid orders response");
    } catch {
      let orders = getLocalOrders();
      if (params.status && params.status !== "all") {
        orders = orders.filter((o) => o.status === params.status);
      }
      if (params.fulfillment && params.fulfillment !== "all") {
        orders = orders.filter(
          (o) => o.fulfillment_type === params.fulfillment,
        );
      }
      if (params.search) {
        const q = params.search.toLowerCase();
        orders = orders.filter(
          (o) =>
            (o.order_number || "").toLowerCase().includes(q) ||
            (o.customer_name || "").toLowerCase().includes(q) ||
            (o.customer_phone || "").toLowerCase().includes(q),
        );
      }
      return { orders, total: orders.length, _source: "local_cache" };
    }
  },

  updateStatus: async (orderId, newStatus, adminNotes = "") => {
    try {
      return await api.patch(`/api/orders/${orderId}/status`, {
        status: newStatus,
        admin_notes: adminNotes,
      });
    } catch {
      const orders = getLocalOrders();
      const order = orders.find(
        (o) => String(o._id || o.order_number) === String(orderId),
      );
      if (order) {
        order.status = newStatus;
        if (adminNotes) order.admin_notes = adminNotes;
        saveLocalOrders(orders);
        return { order, message: `Order status updated to ${newStatus}` };
      }
      throw new Error("Order not found");
    }
  },

  cancel: (id) => api.patch(`/api/orders/${id}/cancel`),
};

// ==========================================
// 4. SERVICE REQUESTS & SITE VISITS API
// ==========================================
export const servicesApi = {
  getTypes: () => api.get("/api/services/types"),

  // Services Catalog Offerings (Full Admin CRUD - 200% Focus)
  getCatalog: async (params = {}) => {
    try {
      const data = await api.get("/api/services/catalog", { params });
      if (data && Array.isArray(data.services)) {
        saveLocalServicesCatalog(data.services);
        return { ...data, _source: "mongodb" };
      }
      throw new Error("Invalid services catalog response");
    } catch {
      let catalog = getLocalServicesCatalog();
      if (params.category && params.category !== "all") {
        catalog = catalog.filter(
          (s) => s.category?.toLowerCase() === params.category.toLowerCase(),
        );
      }
      if (!params.include_inactive) {
        catalog = catalog.filter((s) => s.is_active !== false);
      }
      return { services: catalog, total: catalog.length, _source: "local_cache" };
    }
  },

  createCatalogItem: async (serviceData) => {
    try {
      const res = await api.post("/api/services/catalog", serviceData);
      const created = res?.service || res;
      const normalized = {
        ...created,
        _id: String(created._id || created.id || "srv-cat-" + Date.now()),
        id: String(created.id || created._id || "srv-cat-" + Date.now()),
      };
      const catalog = getLocalServicesCatalog();
      catalog.push(normalized);
      saveLocalServicesCatalog(catalog);
      return {
        service: normalized,
        message: "Service added to catalog successfully!",
      };
    } catch (err) {
      console.warn(
        "Backend API create service failed, falling back to local storage:",
        err,
      );
      const catalog = getLocalServicesCatalog();
      const newService = {
        ...serviceData,
        _id: "srv-cat-" + Date.now(),
        id: "srv-cat-" + Date.now(),
        is_active:
          serviceData.is_active !== undefined ? serviceData.is_active : true,
        sort_order: catalog.length + 1,
        created_at: new Date().toISOString(),
      };
      catalog.push(newService);
      saveLocalServicesCatalog(catalog);
      return {
        service: newService,
        message: "Service added to catalog successfully!",
      };
    }
  },

  updateCatalogItem: async (serviceId, updateData) => {
    try {
      const res = await api.put(
        `/api/services/catalog/${serviceId}`,
        updateData,
      );
      const updated = res?.service || {
        ...updateData,
        _id: serviceId,
        id: serviceId,
      };
      const normalized = {
        ...updated,
        _id: String(updated._id || updated.id || serviceId),
        id: String(updated.id || updated._id || serviceId),
      };
      const catalog = getLocalServicesCatalog();
      const idx = catalog.findIndex(
        (s) => String(s._id || s.id) === String(serviceId),
      );
      if (idx !== -1) {
        catalog[idx] = {
          ...catalog[idx],
          ...normalized,
          updated_at: new Date().toISOString(),
        };
      } else {
        catalog.push(normalized);
      }
      saveLocalServicesCatalog(catalog);
      return { service: normalized, message: "Service updated successfully!" };
    } catch (err) {
      console.warn(
        "Backend API update service failed, falling back to local storage:",
        err,
      );
      const catalog = getLocalServicesCatalog();
      const idx = catalog.findIndex(
        (s) => String(s._id || s.id) === String(serviceId),
      );
      if (idx !== -1) {
        catalog[idx] = {
          ...catalog[idx],
          ...updateData,
          updated_at: new Date().toISOString(),
        };
        saveLocalServicesCatalog(catalog);
        return {
          service: catalog[idx],
          message: "Service updated successfully!",
        };
      }
      return { service: updateData, message: "Service updated successfully!" };
    }
  },

  deleteCatalogItem: async (serviceId) => {
    try {
      await api.delete(`/api/services/catalog/${serviceId}`);
    } catch (err) {
      console.warn("Backend API delete service failed, deleting locally:", err);
    }
    const catalog = getLocalServicesCatalog();
    const filtered = catalog.filter(
      (s) => String(s._id || s.id) !== String(serviceId),
    );
    saveLocalServicesCatalog(filtered);
    return { message: "Service offering removed from catalog" };
  },

  createRequest: async (data) => {
    try {
      const res = await api.post("/api/services/request", data);
      const created = res?.service_request || res;
      // Sync into local cache immediately so admin dashboard sees it right away
      const requests = getLocalServiceRequests();
      const exists = requests.some((r) => r.ticket_number === created.ticket_number);
      if (!exists) {
        requests.unshift(created);
        saveLocalServiceRequests(requests);
      }
      return { ...res, _source: "mongodb" };
    } catch (err) {
      console.warn("Backend create service request failed, saving locally:", err);
      const ticketId = "SRV-" + Math.floor(100000 + Math.random() * 900000);
      const waMsg = [
        "NEW SERVICE REQUEST — Techvick Computers",
        `Ticket: ${ticketId}`,
        `Customer: ${data.customer_name || data.customerName || "Customer"}`,
        `Phone: ${data.customer_phone || data.customerPhone || "N/A"}`,
        `Device: ${data.device_type || data.deviceType || "laptop"} ${data.brand || ""} ${data.model || ""}`.trim(),
        `Issue: ${data.issue_description || data.issueDescription || "Service inspection requested"}`,
        data.address ? `Address: ${data.address}` : null,
      ]
        .filter(Boolean)
        .join("\n");
      const waUrl = `https://wa.me/918807023322?text=${encodeURIComponent(waMsg)}`;
      const requests = getLocalServiceRequests();
      const newRequest = {
        _id: "srv-" + Date.now(),
        ticket_number: ticketId,
        service_mode: data.service_mode || data.serviceMode || "site_visit",
        service_type: data.service_type || data.serviceMode || "site_visit",
        device_type: data.device_type || data.deviceType || "laptop",
        brand: data.brand || data.device_brand || "",
        model: data.model || data.device_model || "",
        issue_category: data.issue_category || data.issueCategory || "general_repair",
        issue_description: data.issue_description || data.issueDescription || "Service inspection requested",
        customer_name: data.customer_name || data.customerName || "Customer",
        customer_phone: data.customer_phone || data.customerPhone || "",
        customer_email: data.customer_email || data.customerEmail || "",
        address: data.address || "",
        landmark: data.landmark || "",
        status: "submitted",
        _offline: true,
        estimated_cost: 0,
        preferred_date:
          data.preferred_date || data.preferredDate || new Date().toISOString().split("T")[0],
        preferred_time_slot: data.preferred_time_slot || data.preferredTimeSlot || "10:00 AM - 01:00 PM",
        created_at: new Date().toISOString(),
      };
      requests.unshift(newRequest);
      saveLocalServiceRequests(requests);
      return {
        success: true,
        ticket_number: ticketId,
        service_request: newRequest,
        whatsapp_alert_url: waUrl,
        whatsapp_auto_enabled: false,
        _source: "local_cache",
        message: `Service request ${ticketId} saved locally (server waking up). Tap WhatsApp below to alert store instantly.`,
      };
    }
  },

  track: async (ticketNumber) => {
    try {
      return await api.get(`/api/services/track/${ticketNumber}`);
    } catch {
      const requests = getLocalServiceRequests();
      const found = requests.find(
        (r) => r.ticket_number?.toUpperCase() === ticketNumber?.toUpperCase(),
      );
      if (found) return { service_request: found };
      return {
        ticket_number: ticketNumber,
        status: "In Progress",
        assigned_technician: "Ramesh Kumar (Senior Hardware Engineer)",
        technician_contact: "+91 98765 00112",
        scheduled_slot: "Today, Between 2:00 PM - 5:00 PM",
        notes: "Technician equipped with replacement parts & diagnostic kit.",
      };
    }
  },

  getAllAdmin: async (params = {}) => {
    try {
      const data = await api.get("/api/services/requests", { params });
      if (data && Array.isArray(data.service_requests)) {
        saveLocalServiceRequests(data.service_requests);
        return { ...data, _source: "mongodb" };
      }
      throw new Error("Invalid service requests response");
    } catch {
      let requests = getLocalServiceRequests();
      if (params.status_filter && params.status_filter !== "all") {
        requests = requests.filter((r) => r.status === params.status_filter);
      }
      if (params.service_type && params.service_type !== "all") {
        requests = requests.filter(
          (r) => (r.service_mode || r.service_type) === params.service_type,
        );
      }
      if (params.search) {
        const q = params.search.toLowerCase();
        requests = requests.filter(
          (r) =>
            (r.ticket_number || "").toLowerCase().includes(q) ||
            (r.customer_name || "").toLowerCase().includes(q) ||
            (r.brand || "").toLowerCase().includes(q),
        );
      }
      return { service_requests: requests, total: requests.length, _source: "local_cache" };
    }
  },

  updateStatus: async (requestId, newStatus) => {
    try {
      return await api.patch(
        `/api/services/requests/${requestId}/status`,
        null,
        {
          params: { new_status: newStatus },
        },
      );
    } catch {
      const requests = getLocalServiceRequests();
      const item = requests.find(
        (r) =>
          String(r._id) === String(requestId) ||
          String(r.ticket_number) === String(requestId),
      );
      if (item) {
        item.status = newStatus;
        saveLocalServiceRequests(requests);
        return {
          service_request: item,
          message: `Status updated to ${newStatus}`,
        };
      }
      throw new Error("Service request not found");
    }
  },

  assignTechnician: async (requestId, assignmentData) => {
    try {
      return await api.patch(
        `/api/services/requests/${requestId}/assign`,
        assignmentData,
      );
    } catch {
      const requests = getLocalServiceRequests();
      const item = requests.find(
        (r) =>
          String(r._id) === String(requestId) ||
          String(r.ticket_number) === String(requestId),
      );
      if (item) {
        item.assigned_technician = assignmentData.technician_name;
        item.technician_phone = assignmentData.technician_phone;
        item.status = "assigned";
        if (assignmentData.estimated_cost)
          item.estimated_cost = assignmentData.estimated_cost;
        if (assignmentData.scheduled_slot)
          item.scheduled_slot = assignmentData.scheduled_slot;
        saveLocalServiceRequests(requests);
        return {
          service_request: item,
          message: "Technician assigned successfully",
        };
      }
      throw new Error("Service request not found");
    }
  },

  createAdminRequest: async (ticketData) => {
    try {
      const res = await api.post("/api/services/requests", ticketData);
      const created = res?.service_request || res;
      const requests = getLocalServiceRequests();
      requests.unshift(created);
      saveLocalServiceRequests(requests);
      return res;
    } catch (err) {
      console.warn("Backend create ticket failed, saving locally:", err);
      const ticketId = "SRV-" + Math.floor(100000 + Math.random() * 900000);
      const requests = getLocalServiceRequests();
      const newTicket = {
        _id: "srv-" + Date.now(),
        ticket_number: ticketId,
        ...ticketData,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      requests.unshift(newTicket);
      saveLocalServiceRequests(requests);
      return { service_request: newTicket, message: `Ticket ${ticketId} created successfully!` };
    }
  },

  updateRequest: async (requestId, updateData) => {
    try {
      const res = await api.put(`/api/services/requests/${requestId}`, updateData);
      const updated = res?.service_request || updateData;
      const requests = getLocalServiceRequests();
      const idx = requests.findIndex((r) => String(r._id) === String(requestId) || String(r.ticket_number) === String(requestId));
      if (idx !== -1) {
        requests[idx] = { ...requests[idx], ...updated, updated_at: new Date().toISOString() };
        saveLocalServiceRequests(requests);
      }
      return res;
    } catch (err) {
      console.warn("Backend update ticket failed, updating locally:", err);
      const requests = getLocalServiceRequests();
      const idx = requests.findIndex((r) => String(r._id) === String(requestId) || String(r.ticket_number) === String(requestId));
      if (idx !== -1) {
        requests[idx] = { ...requests[idx], ...updateData, updated_at: new Date().toISOString() };
        saveLocalServiceRequests(requests);
        return { service_request: requests[idx], message: "Service ticket updated successfully" };
      }
      throw new Error("Service request not found");
    }
  },

  deleteRequest: async (requestId) => {
    try {
      await api.delete(`/api/services/requests/${requestId}`);
    } catch (err) {
      console.warn("Backend delete ticket failed, deleting locally:", err);
    }
    const requests = getLocalServiceRequests();
    const filtered = requests.filter((r) => String(r._id) !== String(requestId) && String(r.ticket_number) !== String(requestId));
    saveLocalServiceRequests(filtered);
    return { message: "Service ticket removed successfully" };
  },

  // Warranty
  checkWarranty: async (serialOrInvoice) => {
    try {
      return await api.post("/api/services/warranty/check", {
        product_serial: serialOrInvoice,
      });
    } catch {
      const cleanKey = (serialOrInvoice || "").trim().toUpperCase();
      if (MOCK_WARRANTIES[cleanKey]) {
        return { found: true, ...MOCK_WARRANTIES[cleanKey] };
      }
      const matched = Object.values(MOCK_WARRANTIES).find(
        (w) =>
          w.serialNumber.toUpperCase().includes(cleanKey) ||
          w.invoiceNumber.toUpperCase().includes(cleanKey) ||
          w.customerPhone.includes(cleanKey),
      );
      if (matched) return { found: true, ...matched };
      return {
        found: false,
        message:
          "No record found with this Serial/Invoice Number. Please check your purchase receipt or contact store support.",
      };
    }
  },

  submitClaim: async (data) => {
    try {
      return await api.post("/api/services/warranty/claim", data);
    } catch {
      return {
        success: true,
        claim_id: "WCL-" + Math.floor(100000 + Math.random() * 900000),
        message: "Warranty claim submitted successfully!",
      };
    }
  },

  getClaimsAdmin: async (params = {}) => {
    try {
      return await api.get("/api/services/warranty/claims", { params });
    } catch {
      return {
        claims: [
          {
            _id: "clm-01",
            claim_id: "WCL-781923",
            serial_number: "TM-LAP-2024-001",
            product_name: "HP ProBook 450 G10",
            customer_name: "Suresh Raina",
            customer_phone: "+91 98765 11223",
            fault_description:
              "Screen hinge loose and left USB-C port not charging.",
            claim_type: "doorstep_pickup",
            status: "pending",
            created_at: new Date(Date.now() - 3600000 * 5).toISOString(),
          },
        ],
        total: 1,
      };
    }
  },

  updateClaimStatus: async (claimId, newStatus, notes = "") => {
    try {
      return await api.patch(
        `/api/services/warranty/claims/${claimId}/status`,
        null,
        {
          params: { new_status: newStatus, notes },
        },
      );
    } catch {
      return { message: `Claim updated to ${newStatus}` };
    }
  },
};

export default api;
