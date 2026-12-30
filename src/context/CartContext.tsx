'use client';

import React, { createContext, useContext, useState, useEffect, useMemo, useCallback } from 'react';
import { Shop, OrderItem } from '@/types';
import { fallbackStore } from '@/lib/firebase';
import { triggerCustomModal } from '@/components/CustomModalInjector';
import { trackMetaAddToCart } from '@/lib/metaPixel';

export const CART_STORAGE_KEY = 'jamanot_customer_cart_data';

export interface CartContextType {
  cartItems: OrderItem[];
  cartShop: Shop | null;
  addToCart: (item: OrderItem, shop: Shop) => void;
  addCustomItem: (item: OrderItem, shop?: Shop) => void;
  addCustomItems: (items: OrderItem[], shop?: Shop) => void;
  replaceCartItem: (oldItemId: string, newItems: OrderItem[]) => void;
  updateQuantity: (itemId: string, delta: number) => void;
  removeFromCart: (itemId: string) => void;
  clearCart: () => void;
  isCartDrawerOpen: boolean;
  highlightCustomItem: boolean;
  customItemInitialText?: string;
  openCartDrawer: (highlightCustom?: boolean, initialCustomText?: string) => void;
  closeCartDrawer: () => void;
  setCartShop: (shop: Shop | null) => void;
  totalCartCount: number;
  subtotal: number;
}

const CartContext = createContext<CartContextType | null>(null);

export const CartProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [cartItems, setCartItems] = useState<OrderItem[]>([]);
  const [cartShop, setCartShop] = useState<Shop | null>(null);
  const [isCartDrawerOpen, setIsCartDrawerOpen] = useState(false);
  const [highlightCustomItem, setHighlightCustomItem] = useState(false);
  const [customItemInitialText, setCustomItemInitialText] = useState<string | undefined>(undefined);
  const [isLoaded, setIsLoaded] = useState(false);

  // ── Load cart from localStorage on mount ──
  useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem(CART_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed.items)) {
            setCartItems(parsed.items);
          }
          if (parsed.shop) {
            setCartShop(parsed.shop);
          }
        }
      } catch (err) {
        console.error('[CartContext] Failed to load cart from localStorage:', err);
      } finally {
        setIsLoaded(true);
      }
    }
  }, []);

  // ── Sync cart item prices/names/stock with live product data ──
  // When admin edits, deletes or restocks a product, the customer's cart
  // is updated instantly: price, name and photoUrl reflect the latest Firestore
  // data; out-of-stock items are flagged so the checkout can warn the user.
  useEffect(() => {
    const syncCartWithProducts = () => {
      setCartItems((prev) => {
        if (prev.length === 0) return prev;
        let changed = false;
        const next = prev.map((item) => {
          // Only reconcile items that came from the product catalogue (have a storeId)
          if (!item.storeId || !item.id) return item;

          // Find the matching live product — the item id may equal the product id
          // or be a variant-suffixed form like `${productId}-opt-${variantId}`.
          const baseProductId = item.id.includes('-opt-') ? item.id.split('-opt-')[0] : item.id;
          const liveProduct =
            fallbackStore.storeProducts.get(item.id) ||
            fallbackStore.storeProducts.get(baseProductId);

          if (!liveProduct) return item; // product deleted — keep as-is until checkout warns

          const updatedItem: OrderItem = { ...item };
          let itemChanged = false;

          // Sync price from the matched variant option or the base price
          if (item.id.includes('-opt-')) {
            const variantId = item.id.split('-opt-')[1];
            const opt = liveProduct.priceOptions?.find((o) => o.id === variantId);
            if (opt && opt.price !== undefined && opt.price !== item.price) {
              updatedItem.price = opt.price;
              itemChanged = true;
            }
          } else if (liveProduct.price !== undefined && liveProduct.price !== item.price) {
            updatedItem.price = liveProduct.price;
            itemChanged = true;
          }

          // Sync name
          if (liveProduct.name && liveProduct.name !== item.name) {
            updatedItem.name = liveProduct.name;
            itemChanged = true;
          }

          // Sync photo
          if (liveProduct.photoUrl !== undefined && liveProduct.photoUrl !== item.photoUrl) {
            updatedItem.photoUrl = liveProduct.photoUrl || undefined;
            itemChanged = true;
          }

          // Flag out-of-stock items so checkout can warn the user
          const isOutOfStock = liveProduct.inStock === false;
          if (isOutOfStock !== item.outOfStock) {
            updatedItem.outOfStock = isOutOfStock;
            itemChanged = true;
          }

          if (itemChanged) changed = true;
          return itemChanged ? updatedItem : item;
        });
        return changed ? next : prev;
      });
    };

    // Sync immediately once and then on every fallbackStore notification
    syncCartWithProducts();
    const unsub = fallbackStore.subscribe(syncCartWithProducts);
    return () => unsub();
  }, []); // run once on mount; the subscription handles all future updates

  // ── Persist cart to localStorage on changes ──
  useEffect(() => {
    if (!isLoaded || typeof window === 'undefined') return;

    if (cartItems.length > 0) {
      try {
        localStorage.setItem(
          CART_STORAGE_KEY,
          JSON.stringify({
            shop: cartShop,
            items: cartItems,
            updatedAt: new Date().toISOString(),
          })
        );
      } catch (err) {
        console.error('[CartContext] Failed to save cart to localStorage:', err);
      }
    } else {
      localStorage.removeItem(CART_STORAGE_KEY);
    }
  }, [cartItems, cartShop, isLoaded]);

  // Totals
  const totalCartCount = useMemo(() => {
    return cartItems.reduce((acc, item) => acc + (item.quantity || 1), 0);
  }, [cartItems]);

  const subtotal = useMemo(() => {
    return cartItems.reduce((acc, item) => {
      if (item.price !== undefined) {
        return acc + item.price * (item.quantity || 1);
      }
      return acc;
    }, 0);
  }, [cartItems]);

  const addToCart = useCallback((item: OrderItem, shop: Shop) => {
    setCartShop((prevShop) => {
      // If adding from another store, update the store reference
      if (!prevShop || prevShop.id !== shop.id) {
        return shop;
      }
      return prevShop;
    });

    setCartItems((prev) => {
      const idx = prev.findIndex((i) => i.id === item.id);
      if (idx >= 0) {
        const updated = [...prev];
        const newQty = (updated[idx].quantity || 1) + (item.quantity || 1);
        updated[idx] = {
          ...updated[idx],
          quantity: newQty,
          qty: String(newQty),
        };
        return updated;
      }
      return [...prev, item];
    });
    trackMetaAddToCart([item], shop?.name);
    triggerCustomModal('ADD_TO_CART');
  }, []);

  const addCustomItems = useCallback((items: OrderItem[], shop?: Shop) => {
    if (shop) {
      setCartShop((prev) => prev || shop);
    }
    setCartItems((prev) => [...prev, ...items]);
    if (items.length > 0) {
      trackMetaAddToCart(items, shop?.name);
      triggerCustomModal('ADD_TO_CART');
    }
  }, []);

  const addCustomItem = useCallback((item: OrderItem, shop?: Shop) => {
    addCustomItems([item], shop);
  }, [addCustomItems]);

  const replaceCartItem = useCallback((oldItemId: string, newItems: OrderItem[]) => {
    setCartItems((prev) => {
      const idx = prev.findIndex((i) => i.id === oldItemId);
      if (idx < 0) return [...prev, ...newItems];
      const copy = [...prev];
      copy.splice(idx, 1, ...newItems);
      return copy;
    });
  }, []);

  const updateQuantity = useCallback((itemId: string, delta: number) => {
    setCartItems((prev) => {
      const idx = prev.findIndex((i) => i.id === itemId);
      if (idx < 0) return prev;

      const current = prev[idx];
      const newQty = (current.quantity || 1) + delta;

      if (newQty <= 0) {
        const filtered = prev.filter((i) => i.id !== itemId);
        return filtered;
      }

      const updated = [...prev];
      updated[idx] = { ...current, quantity: newQty, qty: String(newQty) };
      return updated;
    });
  }, []);

  const removeFromCart = useCallback((itemId: string) => {
    setCartItems((prev) => {
      const filtered = prev.filter((i) => i.id !== itemId);
      if (filtered.length === 0) {
        setCartShop(null);
      }
      return filtered;
    });
  }, []);

  const clearCart = useCallback(() => {
    setCartItems([]);
    setCartShop(null);
    if (typeof window !== 'undefined') {
      localStorage.removeItem(CART_STORAGE_KEY);
    }
  }, []);

  const openCartDrawer = useCallback((highlightCustom?: boolean, initialCustomText?: string) => {
    setHighlightCustomItem(Boolean(highlightCustom));
    setCustomItemInitialText(initialCustomText);
    setIsCartDrawerOpen(true);
    triggerCustomModal('CART_OPEN');
  }, []);

  const closeCartDrawer = useCallback(() => {
    setIsCartDrawerOpen(false);
    setHighlightCustomItem(false);
    setCustomItemInitialText(undefined);
  }, []);

  return (
    <CartContext.Provider
      value={{
        cartItems,
        cartShop,
        addToCart,
        addCustomItem,
        addCustomItems,
        replaceCartItem,
        updateQuantity,
        removeFromCart,
        clearCart,
        isCartDrawerOpen,
        highlightCustomItem,
        customItemInitialText,
        openCartDrawer,
        closeCartDrawer,
        setCartShop,
        totalCartCount,
        subtotal,
      }}
    >
      {children}
    </CartContext.Provider>
  );
};

export const useCart = () => {
  const ctx = useContext(CartContext);
  if (!ctx) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return ctx;
};
