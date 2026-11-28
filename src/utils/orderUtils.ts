import { Order, Shop } from '@/types';
import { fallbackStore } from '@/lib/firebase';

export interface OrderStoreInfo {
  isFromStore: boolean;
  storeId?: string;
  storeName?: string;
  storePhone?: string;
  storeAddress?: string;
  storeLat?: number;
  storeLng?: number;
}

const findCreatorShop = (order: Order): Shop | undefined => {
  if (order.creatorStoreId) {
    const byCreatorStoreId = fallbackStore.shops.get(order.creatorStoreId);
    if (byCreatorStoreId) return byCreatorStoreId;
  }
  const cust = order.customerId ? fallbackStore.users.get(order.customerId) : undefined;
  if (cust?.storeId) {
    const byUserStoreId = fallbackStore.shops.get(cust.storeId);
    if (byUserStoreId) return byUserStoreId;
  }
  if (order.customerId) {
    for (const shop of fallbackStore.shops.values()) {
      if (shop.ownerUserId === order.customerId || shop.assignedUserIds?.includes(order.customerId)) {
        return shop;
      }
    }
  }
  return undefined;
};

/**
 * Checks if an order was created by a Store account.
 * Inspects order.creatorRole, user profile role in fallbackStore, and shop ownership.
 * Note: order.isStoreOrder indicates if the order contains store catalog items,
 * NOT whether the creating user is a store-type user.
 */
export const isOrderFromStore = (order?: Order | null): boolean => {
  if (!order) return false;
  // If explicitly created by a non-store role (customer or helper), it is NOT from a store user
  if (order.creatorRole === 'customer' || order.creatorRole === 'helper') return false;
  // If explicitly created by a store role
  if (order.creatorRole === 'store') return true;
  if (order.creatorStoreId || order.creatorStoreName) return true;
  // Fallback to checking customer/creator account role in fallbackStore
  if (order.customerId) {
    const cust = fallbackStore.users.get(order.customerId);
    if (cust) {
      if (cust.role === 'store' || cust.isStoreApproved || Boolean(cust.storeId)) {
        return true;
      }
      if (cust.role === 'customer' || cust.role === 'helper') {
        return false;
      }
    }
    if (findCreatorShop(order)) {
      return true;
    }
  }
  return false;
};

/**
 * Resolves the creating store's details (name, phone, address, coordinates)
 * for orders placed by a store user.
 */
export const getOrderStoreInfo = (order?: Order | null): OrderStoreInfo => {
  if (!order || !isOrderFromStore(order)) {
    return { isFromStore: false };
  }

  const shop = findCreatorShop(order);
  const cust = order.customerId ? fallbackStore.users.get(order.customerId) : undefined;

  return {
    isFromStore: true,
    storeId: shop?.id || order.creatorStoreId || cust?.storeId,
    storeName: shop?.name || order.creatorStoreName || cust?.displayName || order.customerName || 'Store',
    storePhone:
      shop?.whatsapp ||
      shop?.managerWhatsapp ||
      order.creatorStorePhone ||
      cust?.alternativePhone ||
      cust?.phoneNumber ||
      undefined,
    storeAddress: shop?.location?.address || order.creatorStoreAddress || undefined,
    storeLat: shop?.location?.lat,
    storeLng: shop?.location?.lng,
  };
};

