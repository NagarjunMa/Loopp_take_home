export type CustomerTier = "standard" | "gold" | "vip";

export type OrderStatus = "processing" | "shipped" | "delivered" | "cancelled";

export type RefundStatus = "none" | "partial" | "refunded";

export type DecisionStatus = "approved" | "denied" | "escalated" | "needs_info";

export type TraceEventType =
  | "graph"
  | "tool"
  | "policy"
  | "llm"
  | "verifier"
  | "error";

export type ChatRole = "user" | "assistant";

export type VerificationStatus =
  | "verified"
  | "missing_email"
  | "missing_order_id"
  | "customer_not_found"
  | "order_not_found"
  | "ownership_mismatch";

export type Customer = {
  id: string;
  email: string;
  name: string;
  tier: CustomerTier;
  riskFlags: string[];
  createdAt: string;
};

export type Order = {
  id: string;
  customerId: string;
  status: OrderStatus;
  orderDate: string;
  deliveredAt: string | null;
  totalCents: number;
  paymentMethod: string;
  refundStatus: RefundStatus;
};

export type OrderItem = {
  id: string;
  orderId: string;
  sku: string;
  name: string;
  category: string;
  quantity: number;
  unitPriceCents: number;
  finalSale: boolean;
  digital: boolean;
  personalized: boolean;
};

export type ChatMessage = {
  id: string;
  conversationId: string;
  role: ChatRole;
  content: string;
  createdAt: string;
};

export type Conversation = {
  id: string;
  scenarioId?: string;
  createdAt: string;
  updatedAt: string;
};

export type RefundDecision = {
  id: string;
  conversationId: string;
  orderId?: string;
  status: DecisionStatus;
  amountCents: number;
  ruleIds: string[];
  eligibleItemIds: string[];
  deniedItemIds: string[];
  explanation: string;
  createdAt: string;
};

export type TraceEvent = {
  id: string;
  conversationId: string;
  stepName: string;
  eventType: TraceEventType;
  toolName?: string;
  inputJson?: unknown;
  outputJson?: unknown;
  latencyMs: number;
  tokenInput: number;
  tokenOutput: number;
  estimatedCostUsd: number;
  retryCount: number;
  error?: string;
  ruleIds: string[];
  createdAt: string;
};

export type OrderBundle = {
  order: Order;
  items: OrderItem[];
};

export type OrderOwnershipVerification = {
  status: VerificationStatus;
  customer?: Customer;
  orderId?: string;
  verifiedOrder?: OrderBundle;
  safeMessage: string;
};

export type DemoScenario = {
  id: string;
  label: string;
  description: string;
  customerEmail: string;
  orderId: string;
  starterMessage: string;
  expectedStatus: DecisionStatus;
};

export type Repository = {
  listScenarios(): Promise<DemoScenario[]>;
  findScenario(id: string): Promise<DemoScenario | null>;
  listCustomers(): Promise<Customer[]>;
  findCustomerByEmail(email: string): Promise<Customer | null>;
  findCustomerById(id: string): Promise<Customer | null>;
  findOrderBundle(orderId: string): Promise<OrderBundle | null>;
  verifyOrderOwnership(input: { email?: string; orderId?: string }): Promise<OrderOwnershipVerification>;
  createConversation(scenarioId?: string): Promise<Conversation>;
  getConversation(conversationId: string): Promise<Conversation | null>;
  saveMessage(message: Omit<ChatMessage, "id" | "createdAt">): Promise<ChatMessage>;
  listMessages(conversationId: string): Promise<ChatMessage[]>;
  saveDecision(decision: Omit<RefundDecision, "id" | "createdAt">): Promise<RefundDecision>;
  getLatestDecision(conversationId: string): Promise<RefundDecision | null>;
  saveTraceEvent(event: Omit<TraceEvent, "id" | "createdAt">): Promise<TraceEvent>;
  listTraceEvents(conversationId: string): Promise<TraceEvent[]>;
  resetDemo(): Promise<void>;
};
