import React, { useState, useEffect } from 'react';
import { Order, OrderStatus, LocationData } from '@/types';
import { fallbackStore } from '@/lib/firebase';
import { MapPickerModal } from '../MapPickerModal';
import { HelperOrderMapModal } from '../HelperOrderMapModal';
import { calculateHelperCommission, calculateEstimatedFee, calculateDistanceKm, calculateCustomStoreFee, resolveBaseDeliveryFee } from '@/lib/pricing';
import { fetchRoadRoute } from '@/lib/routeUtils';
import { useModal } from '../CustomModal';
import { useAuth } from '@/context/AuthContext';
import { getItemQuantityNum, getItemUnitPrice, calculateOrderProductCost, isItemAddedByHelper } from '@/lib/itemUtils';
import { formatCreatedAt, formatPlacedDateTime, getElapsedTime, getDeliveryDurationText, getOrderAcceptanceDurationText } from '@/lib/timeUtils';
import {
  X,
  User,
  Phone,
  Bike,
  MapPin,
  ShoppingBag,
  Clock,
  DollarSign,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  FileText,
  UserCheck,
  ShieldAlert,
  Edit2,
  PackageCheck,
  Truck,
  Ban,
  Trash2,
  Calculator,
  Repeat,
  CalendarClock,
  Store,
  Plus,
  AlertCircle,
  Compass,
  Map as MapIcon,
  Navigation,
  Maximize2,
  ExternalLink,
  CreditCard,
  Check,
  Copy,
} from 'lucide-react';
import { AssignHelperModal } from './AssignHelperModal';
import { AdminStoreOrderDetailsModal } from './AdminStoreOrderDetailsModal';

interface AdminOrderDetailsModalProps {
  orderId: string;
  onClose: () => void;
  onOrderDeleted?: (orderId: string) => void;
}

export const AdminOrderDetailsModal: React.FC<AdminOrderDetailsModalProps> = ({
  orderId,
  onClose,
  onOrderDeleted,
}) => {
  const { showAlert, showConfirm } = useModal();
  const { user: currentUser } = useAuth();
  const isSuperAdmin = currentUser?.isSuperAdmin ?? false;
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [selectedShopOrderId, setSelectedShopOrderId] = useState<string | null>(null);

  // Reactive live order state bound to fallbackStore updates
  const [order, setOrder] = useState<Order | undefined>(() => fallbackStore.orders.get(orderId));
  // Its shop orders, read for this order alone (the admin panel no longer
  // loads a slice of all shop orders at startup). Read-only: no helper given.
  const [, setShopOrdersVersion] = useState(0);
  useEffect(() => {
    let cancelled = false;
    fallbackStore.fetchShopOrdersForOrder(orderId).then(() => {
      if (!cancelled) setShopOrdersVersion((v) => v + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [orderId]);
  const [isLoading, setIsLoading] = useState<boolean>(() => !fallbackStore.orders.get(orderId));

  useEffect(() => {
    let isCancelled = false;
    const sync = () => {
      const fresh = fallbackStore.orders.get(orderId);
      if (fresh) {
        setOrder({ ...fresh });
        setIsLoading(false);
      }
    };
    sync();

    if (!fallbackStore.orders.get(orderId)) {
      fallbackStore.getOrder(orderId).then((ord) => {
        if (!isCancelled) {
          if (ord) setOrder({ ...ord });
          setIsLoading(false);
        }
      }).catch(() => {
        if (!isCancelled) setIsLoading(false);
      });
    }

    const unsub = fallbackStore.subscribe(sync);
    return () => {
      isCancelled = true;
      unsub();
    };
  }, [orderId]);

  const [copiedTxId, setCopiedTxId] = useState(false);
  const handleCopyTxId = (txId: string) => {
    if (!txId) return;
    navigator.clipboard.writeText(txId);
    setCopiedTxId(true);
    setTimeout(() => setCopiedTxId(false), 2000);
  };

  // Auto-sync productCost in fallbackStore if helper excluded items or updated shop orders
  useEffect(() => {
    if (!order?.id) return;
    const sos = fallbackStore.getShopOrdersForOrder(order.id);
    const calculated = calculateOrderProductCost(order, sos);
    if (order.productCost !== calculated && calculated >= 0) {
      fallbackStore.updateOrder(order.id, (o) => ({
        ...o,
        productCost: calculated,
      }));
    }
  }, [order?.id, order?.productCost, order?.items]);

  // Map state and refs for accurate pickup/delivery route visualization
  const mapContainerRef = React.useRef<HTMLDivElement>(null);
  const mapInstanceRef = React.useRef<any>(null);
  const layersRef = React.useRef<any[]>([]);
  const [showFullMapModal, setShowFullMapModal] = useState(false);
  const [roadDistanceKm, setRoadDistanceKm] = useState<number | null>(null);

  const helperUser = order?.helperId ? fallbackStore.users.get(order.helperId) : undefined;
  const helperLocation = helperUser?.helperLocation;

  // Initialize and update embedded Leaflet map
  useEffect(() => {
    if (!order) return;

    let isMounted = true;
    let timer: any = null;

    const initMap = async () => {
      if (!mapContainerRef.current) return;

      const pLat = order.pickupLocation?.lat;
      const pLng = order.pickupLocation?.lng;
      const dLat = order.deliveryLocation?.lat;
      const dLng = order.deliveryLocation?.lng;
      const hLat = helperLocation?.lat;
      const hLng = helperLocation?.lng;

      // Only render if at least one coordinate is present
      if (!pLat && !dLat && !hLat) return;

      try {
        const L = await import('leaflet');
        if (!isMounted || !mapContainerRef.current) return;

        // Ensure Leaflet CSS is present
        if (!document.getElementById('leaflet-css-picker')) {
          const link = document.createElement('link');
          link.id = 'leaflet-css-picker';
          link.rel = 'stylesheet';
          link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
          document.head.appendChild(link);
        }

        // Clean existing map instance if container changed
        if (mapInstanceRef.current) {
          try {
            mapInstanceRef.current.remove();
          } catch (e) { }
          mapInstanceRef.current = null;
        }

        const map = L.map(mapContainerRef.current, {
          zoomControl: true,
          scrollWheelZoom: false,
        }).setView([pLat || dLat || hLat || 23.8759, pLng || dLng || hLng || 90.3795], 14);

        mapInstanceRef.current = map;

        L.tileLayer('https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', {
          attribution: '&copy; Google Maps Satellite',
          maxZoom: 20,
        }).addTo(map);

        layersRef.current = [];
        const boundsPoints: [number, number][] = [];

        // 1. Pickup Marker
        if (pLat && pLng) {
          const pickupHtml = `
            <div style="position: relative; display: flex; flex-direction: column; align-items: center; width: 110px; height: 50px; pointer-events: none;">
              <div style="background: #eab308; color: #713f12; font-size: 10px; font-weight: 900; padding: 3px 6px; border-radius: 8px; border: 2px solid white; box-shadow: 0 4px 10px rgba(0,0,0,0.4); white-space: nowrap;">
                📦 Pickup Point
              </div>
              <div style="width: 2px; height: 10px; background: #eab308;"></div>
              <div style="width: 12px; height: 12px; border-radius: 50%; background: #eab308; border: 2.5px solid white; box-shadow: 0 0 8px #eab308;"></div>
            </div>
          `;
          const pickupMarker = L.marker([pLat, pLng], {
            icon: L.divIcon({
              className: 'admin-pickup-marker',
              html: pickupHtml,
              iconSize: [110, 50],
              iconAnchor: [55, 48],
            }),
          }).addTo(map);
          pickupMarker.bindPopup(`<b>📦 Pickup Address:</b><br/>${order.pickupLocation?.address || 'Pickup Point'}`);
          layersRef.current.push(pickupMarker);
          boundsPoints.push([pLat, pLng]);
        }

        // 2. Delivery Marker
        if (dLat && dLng) {
          const deliveryHtml = `
            <div style="position: relative; display: flex; flex-direction: column; align-items: center; width: 110px; height: 50px; pointer-events: none;">
              <div style="background: #10b981; color: white; font-size: 10px; font-weight: 900; padding: 3px 6px; border-radius: 8px; border: 2px solid white; box-shadow: 0 4px 10px rgba(0,0,0,0.4); white-space: nowrap;">
                🏠 Delivery Point
              </div>
              <div style="width: 2px; height: 10px; background: #10b981;"></div>
              <div style="width: 12px; height: 12px; border-radius: 50%; background: #10b981; border: 2.5px solid white; box-shadow: 0 0 8px #10b981;"></div>
            </div>
          `;
          const deliveryMarker = L.marker([dLat, dLng], {
            icon: L.divIcon({
              className: 'admin-delivery-marker',
              html: deliveryHtml,
              iconSize: [110, 50],
              iconAnchor: [55, 48],
            }),
          }).addTo(map);
          deliveryMarker.bindPopup(`<b>🏠 Delivery Address:</b><br/>${order.deliveryLocation?.address || 'Delivery Point'}`);
          layersRef.current.push(deliveryMarker);
          boundsPoints.push([dLat, dLng]);
        }

        // 3. Helper Marker
        if (hLat && hLng) {
          const helperName = helperUser?.displayName || 'Assigned Helper';
          const helperHtml = `
            <div style="position: relative; display: flex; flex-direction: column; align-items: center; width: 110px; height: 50px; pointer-events: none;">
              <div style="background: #3b82f6; color: white; font-size: 10px; font-weight: 900; padding: 3px 6px; border-radius: 8px; border: 2px solid white; box-shadow: 0 4px 10px rgba(0,0,0,0.4); white-space: nowrap;">
                🛵 ${helperName}
              </div>
              <div style="width: 2px; height: 10px; background: #3b82f6;"></div>
              <div style="width: 14px; height: 14px; border-radius: 50%; background: #3b82f6; border: 2.5px solid white; box-shadow: 0 0 10px #3b82f6; animation: pulse 1.5s infinite;"></div>
            </div>
          `;
          const helperMarker = L.marker([hLat, hLng], {
            icon: L.divIcon({
              className: 'admin-helper-marker',
              html: helperHtml,
              iconSize: [110, 50],
              iconAnchor: [55, 48],
            }),
          }).addTo(map);
          helperMarker.bindPopup(`<b>🛵 Helper:</b><br/>${helperName}`);
          layersRef.current.push(helperMarker);
          boundsPoints.push([hLat, hLng]);
        }

        // Draw Road Route Polylines
        if (pLat && pLng && dLat && dLng) {
          fetchRoadRoute([{ lat: pLat, lng: pLng }, { lat: dLat, lng: dLng }]).then((coords) => {
            if (!isMounted || !mapInstanceRef.current) return;
            if (coords.length > 0) {
              const poly = L.polyline(coords, {
                color: '#10b981',
                weight: 5,
                opacity: 0.95,
                lineCap: 'round',
                lineJoin: 'round',
              }).addTo(mapInstanceRef.current);
              layersRef.current.push(poly);

              // Calculate approx road distance
              let dist = 0;
              for (let i = 0; i < coords.length - 1; i++) {
                const c1 = coords[i];
                const c2 = coords[i + 1];
                const R = 6371;
                const dLatR = ((c2[0] - c1[0]) * Math.PI) / 180;
                const dLonR = ((c2[1] - c1[1]) * Math.PI) / 180;
                const a = Math.sin(dLatR / 2) ** 2 + Math.cos((c1[0] * Math.PI) / 180) * Math.cos((c2[0] * Math.PI) / 180) * Math.sin(dLonR / 2) ** 2;
                dist += R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
              }
              setRoadDistanceKm(Math.round(dist * 10) / 10);
            }
          });
        }

        if (hLat && hLng && pLat && pLng) {
          fetchRoadRoute([{ lat: hLat, lng: hLng }, { lat: pLat, lng: pLng }]).then((coords) => {
            if (!isMounted || !mapInstanceRef.current) return;
            if (coords.length > 0) {
              const polyH = L.polyline(coords, {
                color: '#f59e0b',
                weight: 4,
                opacity: 0.9,
                dashArray: '7, 6',
                lineCap: 'round',
                lineJoin: 'round',
              }).addTo(mapInstanceRef.current);
              layersRef.current.push(polyH);
            }
          });
        }

        if (boundsPoints.length > 1) {
          map.fitBounds(L.latLngBounds(boundsPoints), { padding: [50, 50], maxZoom: 16 });
        } else if (boundsPoints.length === 1) {
          map.setView(boundsPoints[0], 15);
        }

        // Invalidate size once rendered
        setTimeout(() => {
          if (isMounted && mapInstanceRef.current) {
            try {
              mapInstanceRef.current.invalidateSize();
            } catch (e) { }
          }
        }, 200);
      } catch (err) {
        console.error('[AdminOrderDetailsModal] Map render error:', err);
      }
    };

    timer = setTimeout(initMap, 100);

    return () => {
      isMounted = false;
      clearTimeout(timer);
      if (mapInstanceRef.current) {
        try {
          mapInstanceRef.current.remove();
        } catch (e) { }
        mapInstanceRef.current = null;
      }
    };
  }, [
    order?.id,
    order?.pickupLocation?.lat,
    order?.pickupLocation?.lng,
    order?.deliveryLocation?.lat,
    order?.deliveryLocation?.lng,
    order?.helperId,
    helperLocation?.lat,
    helperLocation?.lng,
  ]);

  const handleOpenGoogleMapsDirections = () => {
    const p = order?.pickupLocation;
    const d = order?.deliveryLocation;
    if (!d?.lat || !d?.lng) return;
    const originStr = p?.lat && p?.lng ? `&origin=${p.lat},${p.lng}` : '';
    const destStr = `${d.lat},${d.lng}`;
    const url = `https://www.google.com/maps/dir/?api=1${originStr}&destination=${destStr}&travelmode=driving`;
    window.open(url, '_blank');
  };

  // Admin edit modals
  const [showAdminFeeModal, setShowAdminFeeModal] = useState(false);
  const [adminFeeInput, setAdminFeeInput] = useState('');
  const [adminFeeReason, setAdminFeeReason] = useState('');
  const [showAdminCostModal, setShowAdminCostModal] = useState(false);
  const [adminCostInput, setAdminCostInput] = useState('');
  const [showAdminItemsModal, setShowAdminItemsModal] = useState(false);
  const [editItemsInput, setEditItemsInput] = useState('');

  // Admin Service Type change state
  const [showAdminServiceModal, setShowAdminServiceModal] = useState(false);
  const [adminServiceInput, setAdminServiceInput] = useState('');

  // Admin Due Payment state
  const [showAdminDueModal, setShowAdminDueModal] = useState(false);
  const [adminDueAmountInput, setAdminDueAmountInput] = useState('');
  const [adminDueNoteInput, setAdminDueNoteInput] = useState('');

  const handleAdminSaveDue = async (e: React.FormEvent) => {
    e.preventDefault();
    const amount = parseFloat(adminDueAmountInput);
    if (isNaN(amount) || amount < 0) {
      showAlert('সঠিক পরিমাণ লিখুন', 'অনুগ্রহ করে বাকি টাকার সঠিক পরিমাণ লিখুন (০ বা তার বেশি)।', 'warning');
      return;
    }

    if (amount === 0) {
      // Setting due amount to 0 removes the due payment record
      await fallbackStore.removeOrderDuePayment(orderId);
      setShowAdminDueModal(false);
      showAlert('সফল', 'বাকি পেমেন্ট মুছে ফেলা হয়েছে (৳০ নির্ধারণ করায়)।', 'success');
      return;
    }

    if (!adminDueNoteInput.trim()) {
      showAlert('নোট প্রয়োজন', 'অনুগ্রহ করে কাস্টমারের জন্য বাকি পেমেন্টের কারণ লিখুন।', 'warning');
      return;
    }

    await fallbackStore.updateOrder(orderId, (o) => ({
      ...o,
      duePayment: {
        amount,
        note: adminDueNoteInput.trim(),
        addedBy: 'admin',
        addedByName: currentUser?.displayName || 'Admin',
        addedAt: o.duePayment?.addedAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: o.duePayment?.status || 'UNPAID',
      },
    }));

    setShowAdminDueModal(false);
    showAlert('সফল', 'বাকি পেমেন্ট সংরক্ষণ করা হয়েছে। কাস্টমারের পরবর্তী অর্ডারে এটি যোগ হবে।', 'success');
  };

  const handleAdminRemoveDue = async () => {
    const confirmed = await showConfirm(
      'ডিলিট নিশ্চিতকরণ',
      'আপনি কি নিশ্চিতভাবে এই বাকি পেমেন্ট রেকর্ডটি মুছে ফেলতে চান?',
      'হ্যাঁ, মুছে ফেলুন',
      'বাতিল'
    );
    if (!confirmed) return;

    await fallbackStore.removeOrderDuePayment(orderId);
    setShowAdminDueModal(false);
    showAlert('সফল', 'বাকি পেমেন্ট সফলভাবে মুছে ফেলা হয়েছে।', 'success');
  };

  // Admin Two-Way Delivery state
  const [showAdminTwoWayModal, setShowAdminTwoWayModal] = useState(false);
  const [adminTwoWayEnabled, setAdminTwoWayEnabled] = useState(false);
  const [adminReturnWhen, setAdminReturnWhen] = useState<'now' | 'schedule'>('now');
  const [adminDeliveryBackTimeInput, setAdminDeliveryBackTimeInput] = useState('');

  const openTwoWayModal = () => {
    const currentOrder = fallbackStore.orders.get(orderId);
    const isTwoWay = !!currentOrder?.needDeliveryBack;
    setAdminTwoWayEnabled(isTwoWay);
    setAdminReturnWhen(currentOrder?.deliveryBackTime ? 'schedule' : 'now');
    setAdminDeliveryBackTimeInput(
      currentOrder?.deliveryBackTime
        ? currentOrder.deliveryBackTime.substring(0, 16)
        : (() => {
          const d = new Date();
          d.setDate(d.getDate() + 1);
          d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
          return d.toISOString().substring(0, 16);
        })()
    );
    setShowAdminTwoWayModal(true);
  };

  const handleAdminSaveTwoWay = (e: React.FormEvent) => {
    e.preventDefault();
    const currentOrder = fallbackStore.orders.get(orderId);
    if (!currentOrder) return;

    if (adminTwoWayEnabled && adminReturnWhen === 'schedule' && !adminDeliveryBackTimeInput) {
      showAlert('সময় দিন', 'শিডিউল রিটার্নের জন্য তারিখ ও সময় নির্বাচন করুন।', 'warning');
      return;
    }

    const newDeliveryBackTime = adminTwoWayEnabled && adminReturnWhen === 'schedule' && adminDeliveryBackTimeInput
      ? new Date(adminDeliveryBackTimeInput).toISOString()
      : undefined;

    // Calculate updated delivery fee based on two-way status change
    let updatedFee = currentOrder.deliveryFee;
    const rawDist = (() => {
      const p = currentOrder.pickupLocation;
      const d = currentOrder.deliveryLocation;
      if (p?.lat && p?.lng && d?.lat && d?.lng) {
        const R = 6371;
        const dLat = ((d.lat - p.lat) * Math.PI) / 180;
        const dLon = ((d.lng - p.lng) * Math.PI) / 180;
        const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos((p.lat * Math.PI) / 180) * Math.cos((d.lat * Math.PI) / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
        return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 10) / 10;
      }
      return 0;
    })();

    const toggleShopOrders = fallbackStore.getShopOrdersForOrder(orderId);
    const toggleCustomStore = pricingSettings?.customStorePricingEnabled !== false
      ? calculateCustomStoreFee(currentOrder, toggleShopOrders, fallbackStore.pricingSettings, fallbackStore.shops)
      : { count: 0, totalFee: 0, unitFee: 0 };

    const estd = calculateEstimatedFee({
      distanceKm: Math.ceil(rawDist),
      weightKg: Math.ceil(currentOrder.weightKg || 0),
      isReturnRequested: adminTwoWayEnabled,
      productPrice: currentOrder.productCost || 0,
      customStoreItemCount: toggleCustomStore.count,
    }, fallbackStore.pricingSettings);

    if (adminTwoWayEnabled !== !!currentOrder.needDeliveryBack) {
      updatedFee = estd.deliverySubtotal;
    }

    const oldModeText = currentOrder.needDeliveryBack
      ? (currentOrder.deliveryBackTime ? `Scheduled (${new Date(currentOrder.deliveryBackTime).toLocaleString()})` : 'Return Now')
      : 'One-Way (No Return)';
    const newModeText = adminTwoWayEnabled
      ? (newDeliveryBackTime ? `Scheduled (${new Date(newDeliveryBackTime).toLocaleString()})` : 'Return Now')
      : 'One-Way (No Return)';

    fallbackStore.updateOrder(orderId, (o) => ({
      ...o,
      needDeliveryBack: adminTwoWayEnabled,
      needReturnItems: adminTwoWayEnabled,
      deliveryBackTime: newDeliveryBackTime,
      deliveryBackSetAt: adminTwoWayEnabled && newDeliveryBackTime ? (currentOrder.deliveryBackSetAt || new Date().toISOString()) : undefined,
      deliveryFee: o.isFreeDelivery ? 0 : updatedFee,
      originalDeliveryFee: o.isFreeDelivery ? 0 : updatedFee,
      lastEditedBy: 'admin' as const,
      lastEditedAt: new Date().toISOString(),
      editHistory: [
        ...(o.editHistory || []),
        {
          id: `eh-${Date.now()}`,
          timestamp: new Date().toISOString(),
          editedBy: 'admin' as const,
          editedByName: 'Admin',
          changes: [
            {
              field: 'Two-Way Delivery',
              oldValue: oldModeText,
              newValue: newModeText,
            },
          ],
        },
      ],
      statusHistory: [
        ...(o.statusHistory || []),
        {
          id: `sh-${Date.now()}`,
          status: o.status,
          timestamp: new Date().toISOString(),
          actor: 'Admin',
          note: adminTwoWayEnabled
            ? `Two-Way delivery set by Admin (${newDeliveryBackTime ? `Scheduled: ${new Date(newDeliveryBackTime).toLocaleString()}` : 'Return Now'})`
            : 'Order changed to One-Way by Admin',
        },
      ],
    }));

    setShowAdminTwoWayModal(false);
    showAlert(
      'টু-ওয়ে সার্ভিস আপডেট সম্পন্ন',
      adminTwoWayEnabled
        ? `অর্ডারটি সফলভাবে টু-ওয়ে (${newDeliveryBackTime ? 'শিডিউলড রিটার্ন' : 'তাত্ক্ষণিক ফেরত'}) এ রূপান্তর করা হয়েছে।`
        : 'অর্ডারটি ওয়ান-ওয়ে (একমুখী) ডেলিভারিতে রূপান্তর করা হয়েছে।',
      'success'
    );
  };

  const handleAdminSaveItems = (e: React.FormEvent) => {
    e.preventDefault();
    const lines = editItemsInput
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    if (lines.length === 0) return;

    const newItems = lines.map((line, idx) => {
      // Check for (x2) or x2 at the end
      const match = line.match(/\(x(\d+)\)$/i) || line.match(/x(\d+)$/i);
      let qty = '1';
      let name = line;
      if (match) {
        qty = match[1];
        name = line.replace(/\(x\d+\)$/i, '').replace(/x\d+$/i, '').trim();
      }
      return {
        id: `item-${Date.now()}-${idx}`,
        name: name || line,
        qty,
      };
    });

    const currentOrder = fallbackStore.orders.get(orderId);
    if (!currentOrder) return;
    const oldItemsText = (currentOrder.items || []).map((it) => `${it.name}${it.qty ? ` (x${it.qty})` : ''}`).join(', ') || 'Empty';
    const newItemsText = newItems.map((it) => `${it.name}${it.qty ? ` (x${it.qty})` : ''}`).join(', ');

    fallbackStore.updateOrder(orderId, (o) => ({
      ...o,
      items: newItems,
      title: o.service || o.title,
      lastEditedBy: 'admin' as const,
      lastEditedAt: new Date().toISOString(),
      editHistory: [
        ...(o.editHistory || []),
        {
          id: `eh-${Date.now()}`,
          timestamp: new Date().toISOString(),
          editedBy: 'admin' as const,
          editedByName: 'Admin',
          changes: [
            {
              field: 'Order Items',
              oldValue: oldItemsText,
              newValue: newItemsText,
            },
          ],
        },
      ],
      statusHistory: [
        ...(o.statusHistory || []),
        {
          id: `sh-${Date.now()}`,
          status: o.status,
          timestamp: new Date().toISOString(),
          actor: 'Admin',
          note: `Order items updated by Admin to: ${newItemsText}`,
        },
      ],
    }));

    setShowAdminItemsModal(false);
    showAlert('অর্ডার আইটেম আপডেট সম্পন্ন', 'অর্ডারের আইটেম বিস্তারিত সফলভাবে পরিবর্তন করা হয়েছে।', 'success');
  };

  const [activeMapPicker, setActiveMapPicker] = useState<'pickup' | 'delivery' | null>(null);

  // Admin Set Pickup Address Modal
  const [showAdminPickupModal, setShowAdminPickupModal] = useState(false);
  const [pickupInputMode, setPickupInputMode] = useState<'shop' | 'manual'>('shop');
  const [adminPickupAddressText, setAdminPickupAddressText] = useState('');
  const [adminPickupDetailsText, setAdminPickupDetailsText] = useState('');
  const [adminSelectedShopId, setAdminSelectedShopId] = useState('');
  const [shopSearchFilter, setShopSearchFilter] = useState('');

  const handleOpenSetPickupModal = () => {
    const currentOrder = fallbackStore.orders.get(orderId);
    setAdminPickupAddressText(currentOrder?.pickupLocation?.address || '');
    setAdminPickupDetailsText(currentOrder?.pickupLocation?.details || '');
    setAdminSelectedShopId(currentOrder?.shopId || (currentOrder?.selectedShopIds && currentOrder.selectedShopIds[0]) || '');
    setShopSearchFilter('');
    setShowAdminPickupModal(true);
  };

  const handleAdminSaveManualPickup = (e: React.FormEvent) => {
    e.preventDefault();
    if (pickupInputMode === 'shop') {
      const selectedShop = fallbackStore.shops.get(adminSelectedShopId);
      if (!selectedShop) {
        showAlert('দোকান নির্বাচন করুন', 'অনুগ্রহ করে তালিকা থেকে একটি দোকান নির্বাচন করুন।', 'warning');
        return;
      }
      handleAdminSaveAddress('pickup', {
        address: selectedShop.name + (selectedShop.location?.address ? ` (${selectedShop.location.address})` : ''),
        lat: selectedShop.location?.lat,
        lng: selectedShop.location?.lng,
        details: selectedShop.location?.details || selectedShop.description,
      });
      setShowAdminPickupModal(false);
    } else {
      if (!adminPickupAddressText.trim()) {
        showAlert('ঠিকানা লিখুন', 'অনুগ্রহ করে পিকআপ ঠিকানা প্রবেশ করান।', 'warning');
        return;
      }
      handleAdminSaveAddress('pickup', {
        address: adminPickupAddressText.trim(),
        details: adminPickupDetailsText.trim() || undefined,
      });
      setShowAdminPickupModal(false);
    }
  };

  const handleAdminSaveAddress = async (type: 'pickup' | 'delivery', loc: LocationData) => {
    let effectiveAddressId = loc.addressId;
    try {
      const sa = await fallbackStore.recordOrUpsertServerAddress(loc.address, {
        lat: loc.lat,
        lng: loc.lng,
        shortName: loc.name,
        details: loc.details,
      });
      if (sa?.id) effectiveAddressId = sa.id;
    } catch (_) { }

    const locWithId: LocationData = {
      ...loc,
      addressId: effectiveAddressId,
    };

    fallbackStore.updateOrder(orderId, (o) => {
      const changes = [];
      const oldVal = type === 'pickup' ? (o.pickupLocation?.address || 'N/A') : (o.deliveryLocation?.address || 'N/A');
      changes.push({
        field: type === 'pickup' ? 'Pickup Address' : 'Delivery Address',
        oldValue: oldVal,
        newValue: locWithId.address,
      });

      const updatedOrder = {
        ...o,
        pickupLocation: type === 'pickup' ? locWithId : o.pickupLocation,
        deliveryLocation: type === 'delivery' ? locWithId : o.deliveryLocation,
        lastEditedBy: 'admin' as const,
        lastEditedAt: new Date().toISOString(),
        editHistory: [
          ...(o.editHistory || []),
          {
            id: `eh-${Date.now()}`,
            timestamp: new Date().toISOString(),
            editedBy: 'admin' as const,
            editedByName: 'Admin',
            changes,
          },
        ],
        statusHistory: [
          ...(o.statusHistory || []),
          {
            id: `sh-${Date.now()}`,
            status: o.status,
            timestamp: new Date().toISOString(),
            actor: 'Admin',
            note: `${type === 'pickup' ? 'Pickup' : 'Delivery'} address updated to: ${locWithId.address}`,
          },
        ],
      };
      return updatedOrder;
    });
    showAlert('ঠিকানা আপডেট করা হয়েছে', 'ঠিকানা সফলভাবে পরিবর্তন করা হয়েছে এবং কাস্টমারকে জানানো হয়েছে।', 'success');
  };

  if (isLoading) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
        <div className="bg-white p-6 rounded-3xl max-w-sm w-full text-center space-y-3">
          <div className="w-10 h-10 border-4 border-purple-600 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-sm font-bold text-gray-700">অর্ডারের বিবরণ লোড হচ্ছে...</p>
        </div>
      </div>
    );
  }

  if (!order) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
        <div className="bg-white p-6 rounded-3xl max-w-sm w-full text-center space-y-3">
          <p className="text-sm font-bold text-gray-700">Order not found.</p>
          <button onClick={onClose} className="py-2 px-4 bg-purple-900 text-white rounded-xl text-xs font-bold">
            Close
          </button>
        </div>
      </div>
    );
  }

  const isDone = order.status === 'DELIVERED' || order.status === 'CANCELED';
  const durationText = isDone
    ? getDeliveryDurationText(order)
    : getElapsedTime(order);

  // Customer statistics
  const customerOrdersCount = Array.from(fallbackStore.orders.values()).filter(
    (o) => o.customerId === order.customerId
  ).length;

  // Helper info
  const helperInfo = order.helperId ? fallbackStore.users.get(order.helperId) : null;

  // Commission calculation
  const pricingSettings = fallbackStore.pricingSettings;
  const minFee = pricingSettings.feeCalculatorMinFee ?? 20;
  const effectiveFee = Math.max(order.deliveryFee || 0, minFee);
  const helperCommissionAmount = calculateHelperCommission(effectiveFee, pricingSettings);
  const platformRevenue = effectiveFee - helperCommissionAmount;

  // Timeline steps
  const steps: { status: OrderStatus; label: string }[] = [
    { status: 'PENDING', label: 'Request Submitted' },
    { status: 'ACCEPTED', label: 'Accepted / Assigned' },
    { status: 'PURCHASED_EXECUTED', label: 'Purchased / Executed' },
    { status: 'ON_THE_WAY', label: 'On The Way' },
    { status: 'ARRIVED', label: 'Arrived at Location' },
    { status: 'DELIVERED', label: 'Delivered' },
  ];

  const getStepState = (stepStatus: OrderStatus) => {
    const orderIndex = steps.findIndex((s) => s.status === order.status);
    const stepIndex = steps.findIndex((s) => s.status === stepStatus);

    if (order.status === 'CANCELED') return 'CANCELED';
    if (stepIndex < orderIndex) return 'COMPLETED';
    if (stepIndex === orderIndex) return 'CURRENT';
    return 'UPCOMING';
  };

  const handleApproveCancellation = () => {
    if (!order) return;
    fallbackStore.updateOrder(order.id, (o) => ({
      ...o,
      status: 'CANCELED',
      isScheduled: false,
      cancelledAt: new Date().toISOString(),
      cancellationRequest: o.cancellationRequest
        ? { ...o.cancellationRequest, status: 'APPROVED' }
        : { requestedBy: 'customer', reason: 'Cancellation approved by Admin', status: 'APPROVED', createdAt: new Date().toISOString() },
      statusHistory: [
        ...(o.statusHistory || []),
        {
          id: `sh-${Date.now()}`,
          status: 'CANCELED',
          timestamp: new Date().toISOString(),
          actor: 'Admin',
          note: 'Cancellation approved by Admin',
        },
      ],
    }));
    showAlert('ক্যানসেলেশন মঞ্জুর', 'অর্ডার ক্যানসেলেশন মনঞ্জুর করা হয়েছে।', 'info');
  };

  const handleRejectCancellation = () => {
    if (!order) return;
    fallbackStore.updateOrder(order.id, (o) => ({
      ...o,
      cancellationRequest: o.cancellationRequest
        ? { ...o.cancellationRequest, status: 'REJECTED' }
        : undefined,
      statusHistory: [
        ...(o.statusHistory || []),
        {
          id: `sh-${Date.now()}`,
          status: o.status,
          timestamp: new Date().toISOString(),
          actor: 'Admin',
          note: 'Cancellation request rejected by Admin',
        },
      ],
    }));
    showAlert('রিকোয়েস্ট অগ্রাহ্য', 'ক্যানসেলেশন রিকোয়েস্ট রিজেক্ট করা হয়েছে।', 'info');
  };

  const handleApproveFeeAdjustment = () => {
    if (!order.feeAdjustment) return;
    const oldFee = order.deliveryFee;
    const newFee = order.feeAdjustment.amount;
    fallbackStore.updateOrder(order.id, (o) => ({
      ...o,
      deliveryFee: newFee,
      feeAdjustment: { ...o.feeAdjustment!, status: 'APPROVED' },
      lastEditedBy: 'admin' as const,
      lastEditedAt: new Date().toISOString(),
      editHistory: [
        ...(o.editHistory || []),
        {
          id: `eh-${Date.now()}`,
          timestamp: new Date().toISOString(),
          editedBy: 'admin' as const,
          editedByName: currentUser?.displayName || 'Admin',
          changes: [
            {
              field: 'Delivery Fee (Adjustment Approved)',
              oldValue: `৳${oldFee}`,
              newValue: `৳${newFee}`,
            },
          ],
        },
      ],
      statusHistory: [
        ...(o.statusHistory || []),
        {
          id: `sh-${Date.now()}`,
          status: o.status,
          timestamp: new Date().toISOString(),
          actor: 'Admin',
          note: `Approved fee adjustment to ৳${newFee}`,
        },
      ],
    }));
    showAlert('ফি সমন্বয় অনুমোদিত', 'ডেলিভারি ফি আপডেট করা হয়েছে।', 'success');
  };

  const handleRejectFeeAdjustment = () => {
    if (!order.feeAdjustment) return;
    fallbackStore.updateOrder(order.id, (o) => ({
      ...o,
      feeAdjustment: { ...o.feeAdjustment!, status: 'REJECTED' },
      lastEditedBy: 'admin' as const,
      lastEditedAt: new Date().toISOString(),
      statusHistory: [
        ...(o.statusHistory || []),
        {
          id: `sh-${Date.now()}`,
          status: o.status,
          timestamp: new Date().toISOString(),
          actor: 'Admin',
          note: 'Rejected fee adjustment',
        },
      ],
    }));
    showAlert('ফি সমন্বয় বাতিল', 'ডেলিভারি ফি সমন্বয় বাতিল করা হয়েছে।', 'info');
  };

  const handleForceStatusChange = async (targetStatus: OrderStatus) => {
    const confirmed = await showConfirm(
      'স্ট্যাটাস পরিবর্তন',
      `আপনি কি অর্ডারের স্ট্যাটাস '${targetStatus}'-এ পরিবর্তন করতে চান?`,
      'হ্যাঁ, পরিবর্তন করুন',
      'বাতিল'
    );
    if (!confirmed) return;

    fallbackStore.updateOrder(order.id, (o) => {
      const isCanceling = targetStatus === 'CANCELED';
      return {
        ...o,
        status: targetStatus,
        updatedAt: new Date().toISOString(),
        acceptedAt: targetStatus === 'ACCEPTED' && !o.acceptedAt ? new Date().toISOString() : o.acceptedAt,
        deliveredAt: targetStatus === 'DELIVERED' ? new Date().toISOString() : o.deliveredAt,
        cancelledAt: isCanceling ? new Date().toISOString() : undefined,
        cancellationRequest:
          !isCanceling && o.cancellationRequest?.status === 'APPROVED'
            ? undefined
            : o.cancellationRequest,
        cancellationReason: isCanceling ? o.cancellationReason : undefined,
        lastEditedBy: 'admin' as const,
        lastEditedAt: new Date().toISOString(),
        statusHistory: [
          ...(o.statusHistory || []),
          {
            id: `sh-${Date.now()}`,
            status: targetStatus,
            timestamp: new Date().toISOString(),
            actor: 'Admin',
            note: `Status forcefully set to ${targetStatus} by Admin`,
          },
        ],
      };
    });
    showAlert('আপডেট সম্পন্ন', `অর্ডারের স্ট্যাটাস '${targetStatus}' এ সেট করা হয়েছে।`, 'success');
  };

  const handleAdminDirectCancel = async () => {
    const confirmed = await showConfirm(
      'অর্ডার বাতিল',
      'আপনি কি এই অর্ডারটি সরাসরি বাতিল করতে চান? এটি এখনই কার্যকর হবে।',
      'হ্যাঁ, বাতিল করুন',
      'না'
    );
    if (!confirmed) return;
    fallbackStore.updateOrder(order.id, (o) => ({
      ...o,
      status: 'CANCELED',
      isScheduled: false,
      cancelledAt: new Date().toISOString(),
      lastEditedBy: 'admin' as const,
      lastEditedAt: new Date().toISOString(),
      cancellationRequest: o.cancellationRequest
        ? { ...o.cancellationRequest, status: 'APPROVED' }
        : { requestedBy: 'helper', reason: 'Cancelled by Admin', status: 'APPROVED', createdAt: new Date().toISOString() },
      statusHistory: [
        ...(o.statusHistory || []),
        {
          id: `sh-${Date.now()}`,
          status: 'CANCELED' as OrderStatus,
          timestamp: new Date().toISOString(),
          actor: 'Admin',
          note: 'Order cancelled directly by Admin',
        },
      ],
    }));
    showAlert('অর্ডার বাতিল', 'অর্ডারটি সফলভাবে বাতিল করা হয়েছে।', 'info');
  };

  const handleAdminSaveService = (e: React.FormEvent) => {
    e.preventDefault();
    const newService = adminServiceInput.trim();
    if (!newService) return;

    const currentOrder = fallbackStore.orders.get(orderId);
    if (!currentOrder) return;
    const oldService = currentOrder.service || currentOrder.title || 'N/A';

    fallbackStore.updateOrder(orderId, (o) => ({
      ...o,
      service: newService,
      title: newService,
      lastEditedBy: 'admin' as const,
      lastEditedAt: new Date().toISOString(),
      editHistory: [
        ...(o.editHistory || []),
        {
          id: `eh-${Date.now()}`,
          timestamp: new Date().toISOString(),
          editedBy: 'admin' as const,
          editedByName: currentUser?.displayName || 'Admin',
          changes: [
            {
              field: 'Service Type',
              oldValue: oldService,
              newValue: newService,
            },
          ],
        },
      ],
      statusHistory: [
        ...(o.statusHistory || []),
        {
          id: `sh-${Date.now()}`,
          status: o.status,
          timestamp: new Date().toISOString(),
          actor: 'Admin',
          note: `Service type changed from "${oldService}" to "${newService}" by Admin`,
        },
      ],
    }));

    setShowAdminServiceModal(false);
    setAdminServiceInput('');
    showAlert('সার্ভিস আপডেট', `অর্ডারের সার্ভিস টাইপ "${newService}" এ আপডেট করা হয়েছে।`, 'success');
  };

  const handleAdminSaveFee = (e: React.FormEvent) => {
    e.preventDefault();
    const val = parseFloat(adminFeeInput);
    if (isNaN(val) || val < 0) return;
    const oldFee = order.deliveryFee;
    fallbackStore.updateOrder(order.id, (o) => ({
      ...o,
      deliveryFee: val,
      feeAdjustment: {
        amount: val,
        reason: adminFeeReason.trim() || 'Admin manual fee override',
        status: 'APPROVED',
        requestedAt: new Date().toISOString(),
      },
      lastEditedBy: 'admin' as const,
      lastEditedAt: new Date().toISOString(),
      editHistory: [
        ...(o.editHistory || []),
        {
          id: `eh-${Date.now()}`,
          timestamp: new Date().toISOString(),
          editedBy: 'admin' as const,
          editedByName: currentUser?.displayName || 'Admin',
          changes: [
            {
              field: 'Delivery Fee',
              oldValue: `৳${oldFee}`,
              newValue: `৳${val}`,
            },
          ],
        },
      ],
      statusHistory: [
        ...(o.statusHistory || []),
        {
          id: `sh-${Date.now()}`,
          status: o.status,
          timestamp: new Date().toISOString(),
          actor: 'Admin',
          note: `Delivery fee updated to ৳${val} by Admin${adminFeeReason.trim() ? `: ${adminFeeReason.trim()}` : ''}`,
        },
      ],
    }));
    setShowAdminFeeModal(false);
    setAdminFeeInput('');
    setAdminFeeReason('');
    showAlert('ফি আপডেট', `ডেলিভারি ফি ৳${val} এ আপডেট করা হয়েছে।`, 'success');
  };

  const handleAdminSaveCost = (e: React.FormEvent) => {
    e.preventDefault();
    const val = parseFloat(adminCostInput);
    if (isNaN(val) || val < 0) return;
    const oldCost = order.productCost || 0;
    fallbackStore.updateOrder(order.id, (o) => ({
      ...o,
      productCost: val,
      lastEditedBy: 'admin' as const,
      lastEditedAt: new Date().toISOString(),
      editHistory: [
        ...(o.editHistory || []),
        {
          id: `eh-${Date.now()}`,
          timestamp: new Date().toISOString(),
          editedBy: 'admin' as const,
          editedByName: currentUser?.displayName || 'Admin',
          changes: [
            {
              field: 'Product Cost / Budget',
              oldValue: `৳${oldCost}`,
              newValue: `৳${val}`,
            },
          ],
        },
      ],
      statusHistory: [
        ...(o.statusHistory || []),
        {
          id: `sh-${Date.now()}`,
          status: o.status,
          timestamp: new Date().toISOString(),
          actor: 'Admin',
          note: `Product cost/budget updated to ৳${val} by Admin`,
        },
      ],
    }));
    setShowAdminCostModal(false);
    setAdminCostInput('');
    showAlert('বাজেট আপডেট', `পণ্যের খরচ/বাজেট ৳${val} এ আপডেট করা হয়েছে।`, 'success');
  };

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
        <div className="bg-white w-full max-w-3xl rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
          {/* Header */}
          <div className="p-5 bg-gradient-to-r from-purple-950 via-indigo-900 to-purple-900 text-white flex items-center justify-between">
            <div className="flex items-center space-x-3">
              <div className="p-2.5 rounded-2xl bg-white/10 border border-white/20">
                <ShoppingBag className="w-6 h-6 text-purple-200" />
              </div>
              <div>
                <div className="flex items-center space-x-2">
                  <h3 className="font-extrabold text-lg">Order-#{order.id}</h3>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase ${order.status === 'DELIVERED'
                        ? 'bg-emerald-400 text-emerald-950'
                        : order.status === 'CANCELED'
                          ? 'bg-red-400 text-red-950'
                          : 'bg-amber-400 text-amber-950'
                      }`}
                  >
                    {order.status}
                  </span>
                  {order.needDeliveryBack && (
                    <span className="px-2.5 py-0.5 rounded-full bg-indigo-400 text-indigo-950 text-[10px] font-extrabold uppercase flex items-center gap-1">
                      🔁 Return
                    </span>
                  )}
                  {order.isFreeDelivery && (
                    <span className="px-2.5 py-0.5 rounded-full bg-amber-400 text-amber-950 text-[10px] font-extrabold uppercase flex items-center gap-1 shadow-xs">
                      🎁 Reward Claimed
                    </span>
                  )}
                  {(order.customerPayment?.transactionId || order.isPaid) ? (
                    <span className="px-2.5 py-0.5 rounded-full bg-emerald-400 text-emerald-950 text-[10px] font-black uppercase flex items-center gap-1 shadow-xs">
                      <CheckCircle2 className="w-3 h-3 text-emerald-950" />
                      <span>Customer Paid{order.customerPayment?.method ? ` (${order.customerPayment.method})` : ''}</span>
                    </span>
                  ) : (
                    <span className="px-2.5 py-0.5 rounded-full bg-amber-400/25 text-amber-200 border border-amber-400/40 text-[10px] font-extrabold uppercase flex items-center gap-1">
                      <Clock className="w-3 h-3 text-amber-300" />
                      <span>Payment Unpaid</span>
                    </span>
                  )}
                  <span className="px-2.5 py-0.5 rounded-full bg-white/10 text-white text-[10px] font-bold flex items-center space-x-1">
                    <Clock className="w-3 h-3 text-purple-300" />
                    <span>{order.status === 'DELIVERED' ? `delivered in: ${getDeliveryDurationText(order)}` : order.status === 'CANCELED' ? `cancelled in: ${getDeliveryDurationText(order)}` : `Running: ${getElapsedTime(order)}`}</span>
                  </span>
                </div>
                <p className="text-xs text-purple-200 font-medium mt-0.5">
                  {formatCreatedAt(order.createdAt)}
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="p-2 rounded-2xl bg-rose-500/80 hover:bg-rose-600 text-white transition-colors shadow-sm"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Modal Content Body */}
          <div className="p-5 overflow-y-auto space-y-5 flex-1 text-xs">
            {/* 1. Customer & Helper Info Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Customer Box */}
              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-2">
                <div className="flex items-center justify-between text-slate-800 font-extrabold text-xs">
                  <span className="flex items-center space-x-1.5">
                    <User className="w-4 h-4 text-purple-700" />
                    <span>Customer Details (Who Ordered)</span>
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-purple-100 text-purple-900 text-[10px]">
                    {customerOrdersCount} orders placed
                  </span>
                </div>
                <div className="space-y-1 text-slate-700 font-medium">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-sm font-black text-slate-900">{order.customerName}</span>
                    {(() => {
                      const custUser = fallbackStore.users.get(order.customerId);
                      if (!custUser?.labels || custUser.labels.length === 0) return null;
                      return custUser.labels.map((lbl) => (
                        <span key={lbl} className="px-2 py-0.5 rounded-md bg-amber-100 text-purple-950 font-extrabold text-[10px] border border-amber-200">
                          🏷️ {lbl}
                        </span>
                      ));
                    })()}
                  </div>
                  <p className="flex items-center space-x-1">
                    <Phone className="w-3.5 h-3.5 text-slate-400" />
                    <span>Primary Phone: <strong className="text-slate-900">{order.customerPhone || 'N/A'}</strong></span>
                  </p>
                  {order.alternativePhone && (
                    <p className="flex items-center space-x-1">
                      <Phone className="w-3.5 h-3.5 text-slate-400" />
                      <span>Alt Phone: <strong>{order.alternativePhone}</strong></span>
                    </p>
                  )}
                  <p className="text-[11px] text-slate-400">Customer ID: {order.customerId}</p>
                </div>
              </div>

              {/* Helper Box */}
              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-2">
                <div className="flex items-center justify-between text-slate-800 font-extrabold text-xs">
                  <span className="flex items-center space-x-1.5">
                    <Bike className="w-4 h-4 text-indigo-700" />
                    <span>Assigned Helper (Who Accepted)</span>
                  </span>
                  <button
                    onClick={() => setShowAssignModal(true)}
                    className="px-2.5 py-1 rounded-xl bg-purple-900 hover:bg-purple-950 text-white font-extrabold text-[10px] shadow-sm transition-all"
                  >
                    {order.helperId ? 'Reassign Helper' : 'Assign Helper'}
                  </button>
                </div>
                {order.helperId ? (
                  <div className="space-y-1 text-slate-700 font-medium">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-sm font-black text-slate-900">{order.helperName || 'Helper'}</span>
                      {helperInfo?.labels && helperInfo.labels.length > 0 && helperInfo.labels.map((lbl) => (
                        <span key={lbl} className="px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-950 font-extrabold text-[10px] border border-indigo-200">
                          🏷️ {lbl}
                        </span>
                      ))}
                    </div>
                    <p className="flex items-center space-x-1">
                      <Phone className="w-3.5 h-3.5 text-slate-400" />
                      <span>Contact: <strong>{helperInfo?.alternativePhone || 'N/A'}</strong></span>
                    </p>
                    <p className="text-[11px] text-slate-400">Helper ID: {order.helperId}</p>
                    {order.acceptedAt && (
                      <p className="text-[11px] text-indigo-700 font-semibold">
                        Accepted At: {new Date(order.acceptedAt).toLocaleString()}
                      </p>
                    )}
                    {getOrderAcceptanceDurationText(order) && (
                      <div className="mt-2 text-[11px] font-extrabold text-indigo-900 bg-indigo-100/80 px-3 py-1.5 rounded-xl border border-indigo-200 flex items-center space-x-1.5">
                        <Clock className="w-3.5 h-3.5 text-indigo-600" />
                        <span>Accepted in: <strong className="text-indigo-950 font-black">{getOrderAcceptanceDurationText(order)}</strong> after creation</span>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="py-2 text-center text-amber-700 bg-amber-50 rounded-xl border border-amber-200">
                    <div className="font-extrabold text-xs flex items-center justify-center space-x-1.5">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>No Helper Assigned Yet</span>
                    </div>
                    <p className="text-[11px]">Click "Assign Helper" above to assign an active helper anytime.</p>
                    <p className="text-[10px] text-amber-800 font-bold mt-1">Elapsed: {getElapsedTime(order)}</p>
                  </div>
                )}
              </div>
            </div>

            {/* 2. Order Items & Instructions */}
            <div className="bg-white rounded-2xl border border-gray-200 p-4 space-y-3">
              <h4 className="font-extrabold text-xs text-gray-900 uppercase tracking-wider flex items-center space-x-1.5">
                <FileText className="w-4 h-4 text-purple-700" />
                <span>Order Content & Instructions</span>
              </h4>
              <p className="font-black text-sm text-gray-900">{`Order-#${order.id}`}</p>

              {/* Service Type Row */}
              <div className="flex items-center justify-between p-2.5 rounded-xl bg-purple-50 border border-purple-100">
                <div className="flex items-center space-x-2">
                  <span className="text-[11px] font-bold text-purple-700 uppercase tracking-wide">Service Type:</span>
                  <span className="text-xs font-black text-purple-950">
                    {order.service || order.title || <span className="text-gray-400 italic font-normal">Not set</span>}
                  </span>
                </div>
                <button
                  onClick={() => {
                    setAdminServiceInput(order.service || order.title || '');
                    setShowAdminServiceModal(true);
                  }}
                  className="px-2.5 py-1 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-extrabold text-[10px] flex items-center space-x-1 transition-all shadow-sm"
                  title="Change Service Type"
                >
                  <Edit2 className="w-3 h-3" />
                  <span>Change</span>
                </button>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-gray-500 font-bold block text-[11px]">Requested Items List:</span>
                  <button
                    onClick={() => {
                      setEditItemsInput(
                        (order.items || []).map((it) => `${it.name}${it.qty ? ` (x${it.qty})` : ''}`).join('\n')
                      );
                      setShowAdminItemsModal(true);
                    }}
                    className="px-2.5 py-1 rounded-xl bg-purple-100 hover:bg-purple-200 text-purple-900 font-extrabold text-[10px] flex items-center space-x-1 transition-all"
                    title="Edit Customer Order Items"
                  >
                    <Edit2 className="w-3 h-3" />
                    <span>Edit Order Items</span>
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(() => {
                    const currentShopOrders = fallbackStore.getShopOrdersForOrder(order.id);
                    return (order.items || []).map((it) => {
                      const addedStatus = isItemAddedByHelper(it, currentShopOrders, order.status, order.id);
                      const unitPrice = getItemUnitPrice(it, currentShopOrders, order.id);
                      const qtyNum = getItemQuantityNum(it);
                      const linePrice = unitPrice !== undefined ? unitPrice * qtyNum : undefined;

                      return (
                        <div
                          key={it.id}
                          className={`flex items-start justify-between p-2.5 rounded-xl border transition-all ${!addedStatus.isAdded
                              ? 'bg-rose-50/70 border-rose-200'
                              : addedStatus.reason === 'pending'
                                ? 'bg-gray-50 border-gray-100'
                                : 'bg-emerald-50/60 border-emerald-200'
                            }`}
                        >
                          <div className="space-y-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className={`font-bold text-xs ${!addedStatus.isAdded ? 'text-gray-500 line-through' : 'text-gray-900'}`}>
                                {it.name}
                              </span>
                              {it.qty && (
                                <span className="text-[10px] text-gray-500 font-bold bg-white/80 px-1.5 py-0.5 rounded border border-gray-200">
                                  Qty: {it.qty}
                                </span>
                              )}
                            </div>

                            {/* Fulfillment Status Badge */}
                            <div>
                              {!addedStatus.isAdded ? (
                                <span className="inline-flex items-center gap-1 text-[9px] font-black uppercase tracking-wider text-rose-700 bg-rose-100 px-2 py-0.5 rounded-full border border-rose-200">
                                  <X className="w-2.5 h-2.5 text-rose-600" />
                                  {addedStatus.reason === 'not_purchased' ? 'Not Added / Purchased' : 'Excluded from Store Order'}
                                </span>
                              ) : addedStatus.reason === 'pending' ? (
                                <span className="inline-flex items-center gap-1 text-[9px] font-bold text-gray-500 bg-gray-100 px-2 py-0.5 rounded-full border border-gray-200">
                                  <Clock className="w-2.5 h-2.5 text-gray-400" />
                                  Pending Helper
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[9px] font-black uppercase tracking-wider text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-full border border-emerald-200">
                                  <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600" />
                                  {addedStatus.reason === 'in_shop_order' ? 'Added to Store Order' : 'Purchased by Helper'}
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Price Display */}
                          <div className="text-right shrink-0 ml-2">
                            {linePrice !== undefined ? (
                              !addedStatus.isAdded ? (
                                <div>
                                  <span className="font-mono text-xs line-through text-gray-400 font-bold">
                                    ৳{linePrice}
                                  </span>
                                  <span className="block text-[9px] font-black text-rose-600 uppercase">
                                    ৳0 (Excluded)
                                  </span>
                                </div>
                              ) : (
                                <div>
                                  <span className="font-mono text-xs font-black text-emerald-950">
                                    ৳{linePrice}
                                  </span>
                                  {qtyNum > 1 && unitPrice !== undefined && (
                                    <span className="block text-[9px] text-gray-500 font-medium">
                                      (৳{unitPrice} × {qtyNum})
                                    </span>
                                  )}
                                </div>
                              )
                            ) : (
                              <span className="text-[10px] text-gray-400 font-bold italic">
                                Price N/A
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>

              {order.missingItemPreference && (
                <div className="text-[11px]">
                  <span className="text-gray-500 font-semibold">Missing Item Preference: </span>
                  <span className="font-extrabold text-purple-900 px-2 py-0.5 rounded-md bg-purple-50 border border-purple-100">
                    {order.missingItemPreference}
                  </span>
                </div>
              )}

              {/* Missing Pickup Address Alert Banner (If customer didn't provide one) */}
              {!order.pickupLocation?.address && (
                <div className="p-3.5 rounded-2xl bg-gradient-to-r from-amber-50 to-orange-50 border border-amber-300 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-xs font-bold text-amber-950">কাস্টমার কোনো পিকআপ লোকেশন প্রদান করেননি</p>
                      <p className="text-[11px] text-amber-800">অর্ডারের পিকআপ লোকেশন সেট করতে পাশের বাটনে চাপুন।</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleOpenSetPickupModal}
                    className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-black text-xs flex items-center justify-center gap-1.5 shadow-sm transition-all shrink-0 active:scale-95"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Set Pickup Address</span>
                  </button>
                </div>
              )}

              {/* Locations */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-gray-100">
                <div className="p-3 rounded-xl bg-amber-50/60 border border-amber-100 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-[11px] text-amber-900 flex items-center space-x-1">
                      <MapPin className="w-3.5 h-3.5 text-amber-600" />
                      <span>Pickup Location:</span>
                    </span>
                    <button
                      onClick={handleOpenSetPickupModal}
                      className="p-1 rounded-lg bg-amber-200 hover:bg-amber-300 text-amber-900 transition-colors shrink-0 flex items-center gap-1 text-[10px] font-bold px-1.5 cursor-pointer"
                      title={order.pickupLocation?.address ? "Edit Pickup Location" : "Set Pickup Location"}
                    >
                      <Edit2 className="w-3 h-3" />
                      {!order.pickupLocation?.address ? <span>Set Pickup</span> : <span>Edit</span>}
                    </button>
                  </div>
                  <p className="text-gray-900 font-medium leading-relaxed">
                    {order.pickupLocation?.address || (
                      <span className="text-amber-800/80 italic font-semibold text-xs flex items-center gap-1 mt-0.5">
                        <AlertCircle className="w-3 h-3 text-amber-600 inline shrink-0" />
                        <span>Not specified (Click &apos;Set Pickup&apos; to add)</span>
                      </span>
                    )}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-emerald-50/60 border border-emerald-100 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-[11px] text-emerald-900 flex items-center space-x-1">
                      <MapPin className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Delivery Location:</span>
                    </span>
                    <button
                      onClick={() => setActiveMapPicker('delivery')}
                      className="p-1 rounded-lg bg-emerald-200 hover:bg-emerald-300 text-emerald-800 transition-colors shrink-0 cursor-pointer"
                      title="Edit Delivery Location"
                    >
                      <Edit2 className="w-3 h-3" />
                    </button>
                  </div>
                  <p className="text-gray-900 font-medium leading-relaxed">{order.deliveryLocation?.address || 'N/A'}</p>
                </div>
              </div>

              {/* Visual Map Section for Pickup & Delivery Route */}
              {(() => {
                const straightDist = (order.pickupLocation?.lat && order.pickupLocation?.lng && order.deliveryLocation?.lat && order.deliveryLocation?.lng)
                  ? calculateDistanceKm(order.pickupLocation.lat, order.pickupLocation.lng, order.deliveryLocation.lat, order.deliveryLocation.lng)
                  : null;

                const hasAnyCoordinates = Boolean(
                  (order.pickupLocation?.lat && order.pickupLocation?.lng) ||
                  (order.deliveryLocation?.lat && order.deliveryLocation?.lng) ||
                  (helperLocation?.lat && helperLocation?.lng)
                );

                return (
                  <div className="pt-2 border-t border-gray-100 space-y-2.5">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <div className="flex items-center space-x-2">
                        <div className="p-1.5 rounded-lg bg-emerald-50 text-emerald-700">
                          <MapIcon className="w-4 h-4" />
                        </div>
                        <div>
                          <h4 className="font-extrabold text-xs text-gray-900 flex items-center gap-1.5">
                            <span>Route & GPS Locations</span>
                            <span className="text-[10px] font-bold text-gray-600 bg-gray-100 px-2 py-0.5 rounded-full">
                              পিকআপ ও ডেলিভারি ম্যাপ ভিউ
                            </span>
                          </h4>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {straightDist !== null && (
                          <span className="text-[11px] font-black text-emerald-800 bg-emerald-50 px-2.5 py-1 rounded-xl border border-emerald-200 shadow-2xs">
                            📍 {roadDistanceKm ? `${roadDistanceKm} km (Road)` : `${straightDist.toFixed(2)} km`}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => setShowFullMapModal(true)}
                          className="px-2.5 py-1 rounded-xl bg-purple-100 hover:bg-purple-200 text-purple-900 font-extrabold text-xs flex items-center gap-1 transition-all active:scale-95 cursor-pointer shadow-2xs"
                          title="Open Full Interactive Map"
                        >
                          <Maximize2 className="w-3.5 h-3.5 text-purple-700" />
                          <span className="hidden sm:inline">Full Map</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleOpenGoogleMapsDirections}
                          disabled={!order.deliveryLocation?.lat || !order.deliveryLocation?.lng}
                          className="px-2.5 py-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-extrabold text-xs flex items-center gap-1 transition-all active:scale-95 cursor-pointer shadow-xs"
                          title="Open Navigation in Google Maps"
                        >
                          <Navigation className="w-3.5 h-3.5" />
                          <span className="hidden sm:inline">Google Maps</span>
                        </button>
                      </div>
                    </div>

                    {!hasAnyCoordinates ? (
                      <div className="p-4 rounded-2xl bg-amber-50/70 border border-amber-200 text-center space-y-2">
                        <p className="text-xs font-bold text-amber-950">ম্যাপে প্রদর্শনের জন্য জিপিএস কোঅর্ডিনেট নেই</p>
                        <p className="text-[11px] text-amber-800">পিকআপ বা ডেলিভারি লোকেশন ম্যাপে পয়েন্ট করতে নিচের বাটনে চাপুন।</p>
                        <div className="flex items-center justify-center gap-2 pt-1 flex-wrap">
                          <button
                            type="button"
                            onClick={handleOpenSetPickupModal}
                            className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-black text-xs flex items-center gap-1 transition-all cursor-pointer shadow-xs"
                          >
                            <MapPin className="w-3.5 h-3.5" />
                            <span>Set Pickup GPS</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setActiveMapPicker('delivery')}
                            className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs flex items-center gap-1 transition-all cursor-pointer shadow-xs"
                          >
                            <MapPin className="w-3.5 h-3.5" />
                            <span>Set Delivery GPS</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="relative w-full h-[240px] sm:h-[280px] rounded-2xl border border-gray-200 overflow-hidden bg-slate-900 shadow-inner group">
                        <div ref={mapContainerRef} className="w-full h-full z-10" />

                        {/* Missing point badge if one is missing */}
                        {(!order.pickupLocation?.lat || !order.pickupLocation?.lng) && (
                          <div className="absolute top-2.5 left-2.5 z-20 bg-amber-500/90 text-white text-[10px] font-black px-2.5 py-1 rounded-xl shadow-md backdrop-blur-xs flex items-center gap-1">
                            <AlertCircle className="w-3 h-3" />
                            <span>Pickup GPS missing</span>
                            <button
                              type="button"
                              onClick={handleOpenSetPickupModal}
                              className="underline ml-1 cursor-pointer hover:text-amber-100 font-extrabold"
                            >
                              Add
                            </button>
                          </div>
                        )}

                        {/* Legend overlay */}
                        <div className="absolute bottom-2.5 left-2.5 z-20 flex items-center gap-2.5 bg-slate-900/85 backdrop-blur-md px-3 py-1.5 rounded-xl border border-slate-700 text-[10px] font-bold text-white shadow-md">
                          <div className="flex items-center gap-1">
                            <span className="w-2.5 h-2.5 rounded-full bg-amber-400 inline-block shadow-xs"></span>
                            <span>Pickup</span>
                          </div>
                          <div className="flex items-center gap-1">
                            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block shadow-xs"></span>
                            <span>Delivery</span>
                          </div>
                          {helperLocation?.lat && helperLocation?.lng && (
                            <div className="flex items-center gap-1">
                              <span className="w-2.5 h-2.5 rounded-full bg-blue-500 inline-block shadow-xs"></span>
                              <span>Helper</span>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {order.additionalNote && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 font-medium">
                  <span className="font-black text-amber-900 block mb-0.5">Customer Additional Note:</span>
                  <p>{order.additionalNote}</p>
                </div>
              )}

              {order.helperNote && (
                <div className="p-3 rounded-xl bg-purple-50 border border-purple-200 text-purple-950 font-medium">
                  <span className="font-black text-purple-900 block mb-0.5 flex items-center space-x-1">
                    <FileText className="w-3.5 h-3.5 text-purple-700" />
                    <span>Helper Private Note (🔒 Customer hidden):</span>
                  </span>
                  <p className="text-xs text-purple-950 font-semibold">{order.helperNote}</p>
                </div>
              )}

              {/* Two-Way / Return Delivery Settings Card */}
              <div className={`p-4 rounded-2xl border transition-all ${order.needDeliveryBack
                  ? 'bg-indigo-50/90 border-indigo-300 text-indigo-950 shadow-sm'
                  : 'bg-slate-50 border-slate-200 text-slate-800'
                }`}>
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center space-x-2.5">
                    <div className={`p-2.5 rounded-xl ${order.needDeliveryBack ? 'bg-indigo-600 text-white' : 'bg-slate-200 text-slate-600'}`}>
                      <Repeat className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="flex items-center space-x-2">
                        <h4 className="font-extrabold text-xs">Two-Way / Return Service (দ্বিমুখী ডেলিভারি)</h4>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${order.needDeliveryBack ? 'bg-indigo-600 text-white' : 'bg-slate-200 text-slate-700'
                          }`}>
                          {order.needDeliveryBack ? '🔁 Two-Way' : 'One-Way'}
                        </span>
                      </div>
                      {order.needDeliveryBack ? (
                        <p className="text-xs font-bold text-indigo-900 mt-0.5">
                          Return Option:{' '}
                          <strong className="text-indigo-950">
                            {order.deliveryBackTime
                              ? `⏰ Scheduled Return (${new Date(order.deliveryBackTime).toLocaleString('en-BD', { dateStyle: 'medium', timeStyle: 'short' })})`
                              : '⚡ Return Now (তাত্ক্ষণিক ফেরত)'}
                          </strong>
                        </p>
                      ) : (
                        <p className="text-[11px] text-slate-500 font-medium mt-0.5">
                          Standard single delivery. Click button to convert this order into a 2-Way return order.
                        </p>
                      )}
                    </div>
                  </div>
                  <button
                    onClick={openTwoWayModal}
                    className={`py-2 px-3.5 rounded-xl font-extrabold text-xs shadow-sm transition-all flex items-center space-x-1.5 ${order.needDeliveryBack
                        ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                        : 'bg-purple-900 hover:bg-purple-950 text-white'
                      }`}
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                    <span>{order.needDeliveryBack ? 'Edit Two-Way / Option & Times' : 'Make Two-Way Order'}</span>
                  </button>
                </div>
              </div>
              {/* 2b. Helper Shop Orders (Store Requests) */}
              {(() => {
                const shopOrders = fallbackStore.getShopOrdersForOrder(order.id);
                if (shopOrders.length === 0) return null;
                return (
                  <div className="bg-purple-50/60 rounded-2xl border border-purple-200 p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <h4 className="font-extrabold text-xs text-purple-950 uppercase tracking-wider flex items-center space-x-1.5">
                        <ShoppingBag className="w-4 h-4 text-purple-700" />
                        <span>Helper Store Requests (নিবন্ধিত দোকানে হেলপারের পাঠানো অর্ডার)</span>
                      </h4>
                      <span className="px-2.5 py-0.5 rounded-full bg-purple-200 text-purple-900 font-extrabold text-[10px]">
                        {shopOrders.length} Shop Order{shopOrders.length > 1 ? 's' : ''}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {shopOrders.map((so) => {
                        const shop = fallbackStore.shops.get(so.shopId);
                        return (
                          <div key={so.id} className="bg-white rounded-xl p-3 border border-purple-100 shadow-xs space-y-1.5">
                            <div className="flex items-center justify-between">
                              <div className="flex items-center space-x-2">
                                <span className="font-black text-gray-900 text-xs">{so.shopName}</span>
                                {shop?.type && (
                                  <span className="text-[9px] bg-purple-100 text-purple-800 px-2 py-0.5 rounded-full font-black uppercase">
                                    {shop.type}
                                  </span>
                                )}
                              </div>
                              <span className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase ${so.status === 'HANDOVER' || so.status === 'READY' || so.status === 'DELIVERED'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : so.status === 'ACCEPTED'
                                    ? 'bg-blue-100 text-blue-800'
                                    : so.status === 'PREPARING'
                                      ? 'bg-purple-100 text-purple-800'
                                      : so.status === 'CANCELED' || (so.status as string) === 'CANCELLED'
                                        ? 'bg-red-100 text-red-800'
                                        : 'bg-amber-100 text-amber-800'
                                }`}>
                                {so.status}
                              </span>
                            </div>
                            {so.itemsWithPrice && so.itemsWithPrice.length > 0 ? (
                              <div className="bg-gray-50 p-2.5 rounded-lg border border-gray-100 text-xs space-y-1">
                                {so.itemsWithPrice.map((it, idx) => (
                                  <div key={idx} className="flex items-center justify-between text-gray-700">
                                    <span>{it.name}</span>
                                    <span className="font-mono font-bold text-gray-900">৳{it.price ?? 0}</span>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <p className="text-xs text-gray-700 font-semibold bg-gray-50 p-2 rounded-lg border border-gray-100">
                                {so.requestText}
                              </p>
                            )}
                            <div className="flex items-center justify-between text-[11px] pt-1 text-gray-600 flex-wrap gap-2 border-t border-purple-50">
                              <div>
                                <span>Total Price: <strong className="text-purple-900">{so.price !== undefined ? `৳${so.price}` : 'Not set'}</strong></span>
                                {shop?.whatsapp && <span className="ml-3">Phone: <strong className="text-gray-900">{shop.whatsapp}</strong></span>}
                              </div>
                              <button
                                type="button"
                                onClick={() => setSelectedShopOrderId(so.id)}
                                className="px-2.5 py-1 rounded-lg bg-purple-900 hover:bg-purple-950 text-white font-extrabold text-[10px] transition-all flex items-center gap-1 shadow-xs"
                              >
                                <span>Manage Store Order</span>
                                <ExternalLink className="w-2.5 h-2.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* 3. Pricing Calculation Summary */}
            {(() => {
              // Calculate breakdown using the fee calculator settings
              // Raw distance (for display)
              const rawDistanceKm = (() => {
                if (order.approximateDistanceKm && order.approximateDistanceKm > 0) {
                  return order.approximateDistanceKm;
                }
                const p = order.pickupLocation;
                const d = order.deliveryLocation;
                if (p?.lat && p?.lng && d?.lat && d?.lng) {
                  const R = 6371;
                  const dLat = ((d.lat - p.lat) * Math.PI) / 180;
                  const dLon = ((d.lng - p.lng) * Math.PI) / 180;
                  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(p.lat * Math.PI / 180) * Math.cos(d.lat * Math.PI / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
                  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 10) / 10;
                }
                return 0;
              })();
              // Ceil to nearest whole number for pricing (1.2km → 2km, 1.6kg → 2kg)
              const distanceKm = rawDistanceKm > 0 ? Math.ceil(rawDistanceKm) : 0;
              const rawWeightKg = order.weightKg ?? 0;
              const weightKg = rawWeightKg > 0 ? Math.ceil(rawWeightKg) : 0;
              const shopPrices = fallbackStore.getShopOrdersForOrder(order.id);
              const activeShopOrders = shopPrices.filter(so => so.status !== 'CANCELED' && (so.status as string) !== 'CANCELLED');
              const shopTotal = activeShopOrders.reduce((sum, so) => sum + (so.price ?? 0), 0);
              const isReturn = order.needDeliveryBack ?? false;
              const calculatedProductCost = calculateOrderProductCost(order, shopPrices);
              const effectiveProductCost = calculatedProductCost;
              const productCost = calculatedProductCost;

              const excludedItems = (order.items || []).filter((it) => {
                const st = isItemAddedByHelper(it, shopPrices, order.status, order.id);
                return !st.isAdded;
              });
              const hasExcludedItems = excludedItems.length > 0;

              const est = calculateEstimatedFee(
                { distanceKm, weightKg, isReturnRequested: isReturn, productPrice: effectiveProductCost },
                pricingSettings
              );
              const processingFeeValue = est.processingFee || (order.processingFee || 0);
              const customStoreEnabled = pricingSettings?.customStorePricingEnabled !== false;
              const customStorePricing = calculateCustomStoreFee(order, shopPrices, pricingSettings, fallbackStore.shops);
              const customStoreFeeVal = customStoreEnabled
                ? (customStorePricing.totalFee > 0 ? customStorePricing.totalFee : (order.customStoreFee || 0))
                : 0;
              const customStoreCount = customStoreEnabled
                ? (customStorePricing.count > 0 ? customStorePricing.count : (customStoreFeeVal > 0 ? Math.ceil(customStoreFeeVal / (customStorePricing.unitFee || 15)) : 0))
                : 0;
              const platformRevenueTotal = platformRevenue + processingFeeValue;
              const isFreeDeliv = !!order.isFreeDelivery;
              const deliverySubtotalWithCustom = est.deliverySubtotal + customStoreFeeVal;
              const effectiveCustomerDeliveryFee = isFreeDeliv
                ? 0
                : resolveBaseDeliveryFee(order, deliverySubtotalWithCustom, processingFeeValue, est.returnFee || 0);
              const appliedDueVal = order.appliedDuePayment?.amount || 0;
              const totalCollectable = effectiveCustomerDeliveryFee + effectiveProductCost + processingFeeValue + (est.returnFee || 0) + appliedDueVal;
              const feeRows: { label: string; value: string | number; sub?: string; color?: string; bold?: boolean }[] = [
                {
                  label: 'Product Cost (পণ্যের দাম)',
                  value: calculatedProductCost > 0 ? `৳${calculatedProductCost}` : '৳0 (Not set)',
                  sub: shopTotal > 0
                    ? `From ${activeShopOrders.length} active store request(s)`
                    : (calculatedProductCost > 0 ? 'From items added by helper' : 'No items added or confirmed'),
                  color: calculatedProductCost > 0 ? 'text-gray-900 font-black' : 'text-gray-400'
                },
                ...(shopTotal > 0 && shopTotal !== calculatedProductCost ? [{
                  label: 'Shop Orders Total',
                  value: `৳${shopTotal}`,
                  sub: 'Sum of store prices',
                  color: 'text-purple-800'
                }] : []),
                ...(hasExcludedItems ? [{
                  label: `Excluded Items (${excludedItems.length} item${excludedItems.length > 1 ? 's' : ''} not added by helper)`,
                  value: '৳0 (Excluded)',
                  sub: `${excludedItems.map(i => i.name).join(', ')} — helper did not add, excluded from customer bill`,
                  color: 'text-rose-600 font-bold',
                }] : []),
                { label: `Distance Fee (${rawDistanceKm} km → ${distanceKm} km × ৳${est.perKmRate}/km)`, value: distanceKm > 0 ? `৳${est.distanceFee}` : 'No GPS data', sub: 'Rounded up to nearest whole km for pricing', color: 'text-blue-700' },
                { label: `Weight Fee (${rawWeightKg} kg → ${weightKg} kg × ৳${est.perKgRate}/kg)`, value: weightKg > 0 ? `৳${est.weightFee}` : '৳0 (no weight set)', sub: 'Rounded up to nearest whole km for pricing', color: 'text-teal-700' },
                { label: `Delivery Sub-total (min ৳${est.minFee})`, value: `৳${est.deliverySubtotal}`, sub: 'Distance + weight; min fee applied', color: 'text-slate-700' },
                ...(isReturn ? [{ label: `Return/Two-Way Fee (+${est.returnPercent}%)`, value: `৳${est.returnFee}`, sub: 'Return delivery surcharge', color: 'text-indigo-700' }] : []),
                ...(isFreeDeliv ? [{
                  label: 'Free Delivery Reward (ফ্রি ডেলিভারি)',
                  value: '৳0 (Reward Claimed)',
                  sub: `Claimed using ${order.coinsRedeemedForDelivery || 50} coins`,
                  color: 'text-amber-700 font-extrabold',
                }] : []),
                ...(est.processingFee > 0 ? [{ label: `Processing Fee (${pricingSettings.feeCalculatorProcessingFeeType === 'percent' ? pricingSettings.feeCalculatorProcessingFee + '%' : '৳' + pricingSettings.feeCalculatorProcessingFee})`, value: `৳${est.processingFee}`, sub: 'Applied when product cost is set', color: 'text-orange-700' }] : []),
                ...(customStoreFeeVal > 0 ? [{ label: `${customStoreCount} ${customStoreCount > 1 ? 'unlisted stores' : 'unlisted store'} × ৳${customStorePricing.unitFee}`, value: `+৳${customStoreFeeVal}`, sub: 'Applied for purchases from non-listed/custom stores', color: 'text-indigo-700 font-extrabold' }] : []),
                ...(appliedDueVal > 0 ? [{ label: `Previous Order Due (পূর্বের বাকি)`, value: `+৳${appliedDueVal}`, sub: order.appliedDuePayment?.note || 'Carried over from previous completed order', color: 'text-red-600 font-extrabold' }] : []),
              ];

              return (
                <div className="bg-white rounded-2xl border border-gray-200 p-4 space-y-4">
                  <h4 className="font-extrabold text-xs text-gray-900 uppercase tracking-wider flex items-center space-x-1.5">
                    <Calculator className="w-4 h-4 text-emerald-600" />
                    <span>Pricing Calculation Summary</span>
                  </h4>

                  {/* Charge Breakdown Table */}
                  <div className="space-y-1.5">
                    <p className="text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-2">Charge Breakdown</p>
                    <div className="divide-y divide-gray-100 rounded-xl border border-gray-100 overflow-hidden">
                      {feeRows.map((row, idx) => (
                        <div key={idx} className="flex items-center justify-between px-3 py-2 bg-white hover:bg-gray-50/80 transition-colors">
                          <div>
                            <span className="text-xs font-semibold text-gray-700">{row.label}</span>
                            {row.sub && <p className="text-[10px] text-gray-400">{row.sub}</p>}
                          </div>
                          <span className={`text-xs font-black ${row.color || 'text-gray-900'}`}>{row.value}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Final Summary Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-center">
                      <span className="text-[10px] font-bold text-emerald-700 uppercase block">Delivery Fee</span>
                      <span className="text-sm font-black text-emerald-900">৳{effectiveCustomerDeliveryFee}</span>
                      {isFreeDeliv ? (
                        <div className="mt-1">
                          <span className="text-[9px] font-black text-amber-800 bg-amber-100 border border-amber-300 px-1.5 py-0.5 rounded-full inline-block">
                            🎁 Reward Claimed
                          </span>
                        </div>
                      ) : (
                        <>
                          {est.isBaseFeeApplied && !order.feeAdjustment && (
                            <div className="mt-1">
                              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-800 border border-emerald-200 leading-none inline-block">
                                Base fee counted
                              </span>
                            </div>
                          )}
                          <p className="text-[9px] text-emerald-600 mt-0.5">Charged to customer</p>
                        </>
                      )}
                    </div>
                    <div className="p-3 rounded-xl bg-gray-50 border border-gray-200 text-center">
                      <span className="text-[10px] font-bold text-gray-500 uppercase block">Product Cost</span>
                      <span className="text-sm font-black text-gray-900">{calculatedProductCost > 0 ? `৳${calculatedProductCost}` : '—'}</span>
                      <p className="text-[9px] text-gray-400 mt-0.5">Collected from customer</p>
                    </div>
                    <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200 text-center">
                      <span className="text-[10px] font-bold text-indigo-700 uppercase block">Helper Payout ({pricingSettings.helperCommissionPercent}%)</span>
                      <span className="text-sm font-black text-indigo-900">৳{helperCommissionAmount}</span>
                      <p className="text-[9px] text-indigo-600 mt-0.5">
                        {isFreeDeliv ? 'Platform subsidy' : 'of delivery fee'}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-purple-50 border border-purple-200 text-center">
                      <span className="text-[10px] font-bold text-purple-700 uppercase block">Platform Revenue</span>
                      <span className="text-sm font-black text-purple-950">৳{platformRevenueTotal}</span>
                      <p className="text-[9px] text-purple-600 mt-0.5">
                        {100 - pricingSettings.helperCommissionPercent}% fee{processingFeeValue > 0 ? ` + ৳${processingFeeValue} processing` : ''}
                      </p>
                    </div>
                  </div>

                  {/* Total Collectable */}
                  <div className="rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 p-4 text-white">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xs font-bold text-emerald-100 uppercase tracking-wide">Total Collected / Collectable</p>
                        <p className="text-[10px] text-emerald-200 mt-0.5">
                          Delivery Fee + Product Cost{processingFeeValue > 0 ? ' + Processing Fee' : ''}
                        </p>
                      </div>
                      <div className="text-right">
                        <span className="text-2xl font-black">৳{totalCollectable}</span>
                        <p className="text-[10px] text-emerald-200">
                          ({effectiveCustomerDeliveryFee} fee{isFreeDeliv ? ' [Reward Claimed]' : ''} + {calculatedProductCost > 0 ? calculatedProductCost : 0} products{processingFeeValue > 0 ? ` + ${processingFeeValue} processing` : ''})
                        </p>
                      </div>
                    </div>
                    {order.status !== 'DELIVERED' && (
                      <p className="text-[10px] text-emerald-200 mt-2 italic">
                        ⚠ Order not yet delivered — amount is collectable but not yet confirmed
                      </p>
                    )}
                  </div>

                  {/* ── CUSTOMER PAYMENT RECORD (Paid via Pay button on Order Details) ── */}
                  <div className={`p-4 rounded-2xl border shadow-2xs space-y-3 transition-all ${(order.customerPayment?.transactionId || order.isPaid)
                      ? 'bg-gradient-to-br from-emerald-50/90 to-teal-50/60 border-emerald-200'
                      : 'bg-gray-50/70 border-gray-200'
                    }`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <div className={`p-2 rounded-xl text-white shadow-2xs ${(order.customerPayment?.transactionId || order.isPaid) ? 'bg-emerald-600' : 'bg-gray-400'
                          }`}>
                          <CreditCard className="w-4 h-4" />
                        </div>
                        <div>
                          <h5 className="text-xs font-black text-gray-900 uppercase tracking-wider flex items-center gap-1.5">
                            <span>Customer Payment Record</span>
                            <span className="text-[10px] font-normal text-gray-500 normal-case">(গ্রাহকের পেমেন্ট তথ্য)</span>
                          </h5>
                          <p className="text-[10px] text-gray-500">
                            Payment submitted via Pay button on Customer Order Details
                          </p>
                        </div>
                      </div>

                      <div>
                        {(order.customerPayment?.transactionId || order.isPaid) ? (
                          <span className="px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider inline-flex items-center gap-1 bg-emerald-100 text-emerald-900 border border-emerald-300 shadow-2xs">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                            Paid ৳{order.customerPayment?.amount ?? totalCollectable}
                          </span>
                        ) : (
                          <span className="px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider inline-flex items-center gap-1 bg-amber-100 text-amber-900 border border-amber-300">
                            <Clock className="w-3 h-3 text-amber-700" />
                            Pending Customer Payment
                          </span>
                        )}
                      </div>
                    </div>

                    {(order.customerPayment?.transactionId || order.isPaid) ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-xs pt-1">
                        {/* Payment Method */}
                        <div className="p-2.5 rounded-xl bg-white border border-emerald-100 space-y-0.5">
                          <span className="text-[10px] font-bold text-gray-400 uppercase block">Payment Method</span>
                          <span className="text-xs font-black text-gray-900 flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                            <span>{order.customerPayment?.method || 'Direct / App Pay'}</span>
                          </span>
                        </div>

                        {/* Amount Paid */}
                        <div className="p-2.5 rounded-xl bg-white border border-emerald-100 space-y-0.5">
                          <span className="text-[10px] font-bold text-gray-400 uppercase block">Amount Paid</span>
                          <span className="text-xs font-black text-emerald-800 font-mono">
                            ৳{order.customerPayment?.amount ?? totalCollectable}
                          </span>
                        </div>

                        {/* Transaction ID with Copy */}
                        <div className="p-2.5 rounded-xl bg-white border border-emerald-100 space-y-0.5">
                          <span className="text-[10px] font-bold text-gray-400 uppercase block">Transaction ID (TxID)</span>
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-xs font-mono font-bold text-purple-950 truncate" title={order.customerPayment?.transactionId || 'N/A'}>
                              {order.customerPayment?.transactionId || 'Direct'}
                            </span>
                            {order.customerPayment?.transactionId && (
                              <button
                                type="button"
                                onClick={() => handleCopyTxId(order.customerPayment!.transactionId)}
                                className="p-1 rounded-md bg-purple-50 hover:bg-purple-100 text-purple-700 transition-colors shrink-0"
                                title="Copy TxID"
                              >
                                {copiedTxId ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Paid Time */}
                        <div className="p-2.5 rounded-xl bg-white border border-emerald-100 space-y-0.5">
                          <span className="text-[10px] font-bold text-gray-400 uppercase block">Paid At</span>
                          <span className="text-[11px] font-bold text-gray-700">
                            {order.customerPayment?.paidAt ? formatPlacedDateTime(order.customerPayment.paidAt) : (order.paidAt ? formatPlacedDateTime(order.paidAt) : 'Recently')}
                          </span>
                        </div>

                        {/* Account Details if provided */}
                        {order.customerPayment?.accountDetails && (
                          <div className="col-span-1 sm:col-span-2 lg:col-span-4 p-2.5 rounded-xl bg-white border border-emerald-100 flex items-center justify-between text-xs flex-wrap gap-2">
                            <div>
                              <span className="text-[10px] font-bold text-gray-400 uppercase block">Recipient Account Details:</span>
                              <span className="font-semibold text-gray-800">{order.customerPayment.accountDetails}</span>
                            </div>
                            {order.customerPayment.status && (
                              <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 font-extrabold text-[9px] border border-emerald-200 uppercase">
                                Status: {order.customerPayment.status}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="p-3 rounded-xl bg-amber-50/60 border border-amber-200/60 text-xs text-amber-900 flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                        <span>কাস্টমার এখনও অর্ডার ডিটেইলস পেজের ‘Pay’ বাটনের মাধ্যমে পেমেন্ট সম্পন্ন করেননি।</span>
                      </div>
                    )}
                  </div>

                  {/* Payment Settlement Status Card */}
                  <div className="p-3.5 rounded-2xl border border-gray-200 bg-white shadow-2xs space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <CreditCard className="w-4 h-4 text-purple-700" />
                        <h5 className="text-xs font-black text-gray-900 uppercase tracking-wider">
                          Payment Settlement Status
                        </h5>
                      </div>
                      <div className="flex items-center gap-2">
                        {order.isPaid ? (
                          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider inline-flex items-center gap-1 bg-emerald-100 text-emerald-800 border border-emerald-300">
                            <CheckCircle2 className="w-3 h-3 text-emerald-600" /> Fully Paid
                          </span>
                        ) : (
                          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider inline-block bg-amber-100 text-amber-800 border border-amber-300">
                            Pending Settlement
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            const updated = await fallbackStore.toggleOrderPaidStatus(order.id);
                            if (updated) setOrder({ ...updated });
                          }}
                          className="px-2 py-0.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-800 text-[10px] font-extrabold transition-all border border-gray-200"
                        >
                          {order.isPaid ? 'Mark Unpaid' : 'Mark Paid'}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                      {/* Customer Payment Settlement Tile */}
                      <div className="p-2.5 rounded-xl bg-gray-50 border border-gray-100 flex items-center justify-between">
                        <div>
                          <span className="text-[10px] font-bold text-gray-500 uppercase block">Customer Payment</span>
                          <span className="text-xs font-black text-gray-900">
                            {(order.customerPayment?.transactionId || order.isPaid)
                              ? `Paid (${order.customerPayment?.method || 'Direct'})`
                              : 'Pending Payment'}
                          </span>
                          {(order.customerPayment?.paidAt || order.paidAt) && (
                            <span className="text-[9px] text-emerald-600 block">
                              Settled: {new Date(order.customerPayment?.paidAt || order.paidAt!).toLocaleDateString()}
                            </span>
                          )}
                        </div>
                        <span className={`px-2 py-0.5 rounded-full text-[9px] font-extrabold uppercase ${(order.customerPayment?.transactionId || order.isPaid)
                            ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                            : 'bg-amber-100 text-amber-800 border border-amber-200'
                          }`}>
                          {(order.customerPayment?.transactionId || order.isPaid) ? 'Paid' : 'Unpaid'}
                        </span>
                      </div>

                      <div className="p-2.5 rounded-xl bg-gray-50 border border-gray-100 flex items-center justify-between">
                        <div>
                          <span className="text-[10px] font-bold text-gray-500 uppercase block">Helper Commission</span>
                          <span className="text-xs font-black text-gray-900">
                            {order.isHelperPaid ? 'Paid to Platform' : 'Pending Payback'}
                          </span>
                          {order.helperPaidAt && (
                            <span className="text-[9px] text-emerald-600 block">
                              Settled: {new Date(order.helperPaidAt).toLocaleDateString()}
                            </span>
                          )}
                        </div>
                        <span className={`px-2 py-0.5 rounded-full text-[9px] font-extrabold uppercase ${order.isHelperPaid ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' : 'bg-amber-100 text-amber-800 border border-amber-200'
                          }`}>
                          {order.isHelperPaid ? 'Settled' : 'Due'}
                        </span>
                      </div>

                      {(order.shopId || (order.selectedShopIds && order.selectedShopIds.length > 0) || order.isStoreOrder) ? (
                        <div className="p-2.5 rounded-xl bg-gray-50 border border-gray-100 flex items-center justify-between">
                          <div>
                            <span className="text-[10px] font-bold text-gray-500 uppercase block">Store Payout</span>
                            <span className="text-xs font-black text-gray-900">
                              {order.isStorePaid ? 'Disbursed to Store' : 'Pending Disbursement'}
                            </span>
                            {order.storePaidAt && (
                              <span className="text-[9px] text-emerald-600 block">
                                Disbursed: {new Date(order.storePaidAt).toLocaleDateString()}
                              </span>
                            )}
                          </div>
                          <span className={`px-2 py-0.5 rounded-full text-[9px] font-extrabold uppercase ${order.isStorePaid ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' : 'bg-amber-100 text-amber-800 border border-amber-200'
                            }`}>
                            {order.isStorePaid ? 'Disbursed' : 'Due'}
                          </span>
                        </div>
                      ) : (
                        <div className="p-2.5 rounded-xl bg-gray-50 border border-gray-100 flex items-center justify-between">
                          <div>
                            <span className="text-[10px] font-bold text-gray-500 uppercase block">Store Payout</span>
                            <span className="text-xs font-semibold text-gray-400">Not a Store Order</span>
                          </div>
                          <span className="px-2 py-0.5 rounded-full text-[9px] font-bold text-gray-400 bg-gray-200">N/A</span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* 4. Cancellation / Fee Adjustment Alert Banners */}
            {order.cancellationRequest && (
              <div className="p-4 rounded-2xl border border-red-200 bg-red-50 text-red-950 space-y-2">
                <div className="flex items-center justify-between font-extrabold">
                  <span className="flex items-center space-x-1.5 text-red-700">
                    <ShieldAlert className="w-4 h-4" />
                    <span>Cancellation Requested by {order.cancellationRequest.requestedBy}</span>
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-red-200 text-red-900 text-[10px]">
                    Status: {order.cancellationRequest.status}
                  </span>
                </div>
                <p className="italic bg-white/70 p-2.5 rounded-xl border border-red-100">
                  Reason: "{order.cancellationRequest.reason}"
                </p>

                {order.cancellationRequest.status === 'PENDING' && (
                  <div className="flex space-x-2 pt-1">
                    <button
                      onClick={handleApproveCancellation}
                      className="flex-1 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-extrabold shadow-sm transition-all"
                    >
                      Approve Order Cancellation
                    </button>
                    <button
                      onClick={handleRejectCancellation}
                      className="flex-1 py-2 rounded-xl bg-gray-200 hover:bg-gray-300 text-gray-800 font-extrabold transition-all"
                    >
                      Reject Cancellation
                    </button>
                  </div>
                )}
              </div>
            )}

            {order.feeAdjustment && (
              <div className={`p-4 rounded-2xl border space-y-2 text-xs ${order.feeAdjustment.status === 'APPROVED'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                  : 'border-amber-200 bg-amber-50 text-amber-950'
                }`}>
                <div className="flex items-center justify-between font-extrabold">
                  <span className="flex items-center space-x-1.5">
                    <AlertTriangle className={`w-4 h-4 ${order.feeAdjustment.status === 'APPROVED' ? 'text-emerald-600' : 'text-amber-600'}`} />
                    <span>Helper Delivery Fee Adjustment</span>
                  </span>
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${order.feeAdjustment.status === 'APPROVED'
                      ? 'bg-emerald-200 text-emerald-900'
                      : 'bg-amber-200 text-amber-900'
                    }`}>
                    {order.feeAdjustment.status}
                  </span>
                </div>
                <p>
                  Original Fee: ৳{order.originalDeliveryFee} → Updated Fee: <strong>৳{order.feeAdjustment.amount}</strong>
                </p>
                {order.feeAdjustment.reason && (
                  <p className="italic bg-white/70 p-2 rounded-xl border border-current/10">
                    Note: &quot;{order.feeAdjustment.reason}&quot;
                  </p>
                )}
              </div>
            )}

            {/* 5. Live Status Timeline & History Audit Log */}
            <div className="bg-white rounded-2xl border border-gray-200 p-4 space-y-3">
              <h4 className="font-extrabold text-xs text-gray-900 uppercase tracking-wider flex items-center space-x-1.5">
                <Clock className="w-4 h-4 text-purple-700" />
                <span>Status Timeline & History Audit Log</span>
              </h4>

              <div className="space-y-2 relative pl-4 border-l-2 border-purple-100">
                {(order.statusHistory || []).map((h, i) => (
                  <div key={h.id || i} className="relative space-y-0.5">
                    <div className="w-2.5 h-2.5 rounded-full bg-purple-600 absolute -left-[21px] top-1 border-2 border-white" />
                    <div className="flex items-center justify-between">
                      <span className="font-black text-gray-900">{h.status}</span>
                      <span className="text-[10px] text-gray-400 font-medium">
                        {new Date(h.timestamp).toLocaleString()}
                      </span>
                    </div>
                    <p className="text-gray-600 font-medium">
                      By: <strong className="text-purple-900">{h.actor}</strong> {h.note ? `• ${h.note}` : ''}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {/* 5b. Customer & Order Edit History Diffs */}
            {order.editHistory && order.editHistory.length > 0 && (
              <div className="bg-amber-50/70 rounded-2xl border border-amber-200 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="font-extrabold text-xs text-amber-950 uppercase tracking-wider flex items-center space-x-1.5">
                    <Edit2 className="w-4 h-4 text-amber-700" />
                    <span>Customer Edit History &amp; Change Logs (পরিবর্তনের ইতিহাস)</span>
                  </h4>
                  <span className="px-2 py-0.5 rounded-full bg-amber-200 text-amber-900 font-extrabold text-[10px]">
                    {order.editHistory.length} Edit{order.editHistory.length > 1 ? 's' : ''}
                  </span>
                </div>
                <div className="space-y-3">
                  {order.editHistory.map((item, idx) => (
                    <div key={item.id || idx} className="bg-white rounded-xl p-3 border border-amber-200/80 shadow-xs space-y-1.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-extrabold text-amber-900">
                          Edited by {item.editedByName || item.editedBy} ({item.editedBy.toUpperCase()})
                        </span>
                        <span className="text-gray-400 font-medium">
                          {new Date(item.timestamp).toLocaleString()}
                        </span>
                      </div>
                      <div className="space-y-1 pt-1 border-t border-gray-100">
                        {(item.changes || []).map((change, cIdx) => (
                          <div key={cIdx} className="text-xs flex flex-wrap items-baseline justify-between gap-2 p-1.5 rounded-lg bg-gray-50">
                            <span className="font-bold text-gray-700">{change.field}:</span>
                            <span className="font-medium text-right">
                              <span className="line-through text-red-600 mr-1.5">{change.oldValue}</span>
                              <span className="text-emerald-700 font-bold">→ {change.newValue}</span>
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 6. Admin Force Action Buttons */}
            <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3">
              <span className="text-[11px] font-extrabold text-slate-700 uppercase tracking-wider block">
                Admin Override & Edit Actions:
              </span>

              {/* Status Progression Buttons — available for ALL orders including CANCELED */}
              <div>
                <p className="text-[10px] text-slate-500 font-bold uppercase mb-1.5">Force Status Change:</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => setShowAssignModal(true)}
                    className="py-2 px-3 rounded-xl bg-indigo-900 hover:bg-indigo-950 text-white font-extrabold text-xs shadow-sm transition-all flex items-center space-x-1"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    <span>Assign / Reassign Helper</span>
                  </button>
                  {order.status !== 'PENDING' && (
                    <button
                      onClick={() => handleForceStatusChange('PENDING')}
                      className="py-2 px-3 rounded-xl bg-gray-500 hover:bg-gray-600 text-white font-extrabold text-xs shadow-sm transition-all"
                    >
                      ← PENDING
                    </button>
                  )}
                  {order.status !== 'ACCEPTED' && (
                    <button
                      onClick={() => handleForceStatusChange('ACCEPTED')}
                      className="py-2 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-xs shadow-sm transition-all"
                    >
                      → ACCEPTED
                    </button>
                  )}
                  {order.status !== 'PURCHASED_EXECUTED' && (
                    <button
                      onClick={() => handleForceStatusChange('PURCHASED_EXECUTED')}
                      className="py-2 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs shadow-sm transition-all flex items-center space-x-1"
                    >
                      <PackageCheck className="w-3.5 h-3.5" />
                      <span>→ PURCHASED</span>
                    </button>
                  )}
                  {order.status !== 'ON_THE_WAY' && (
                    <button
                      onClick={() => handleForceStatusChange('ON_THE_WAY')}
                      className="py-2 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-extrabold text-xs shadow-sm transition-all flex items-center space-x-1"
                    >
                      <Truck className="w-3.5 h-3.5" />
                      <span>→ ON THE WAY</span>
                    </button>
                  )}
                  {order.status !== 'ARRIVED' && (
                    <button
                      onClick={() => handleForceStatusChange('ARRIVED')}
                      className="py-2 px-3 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-extrabold text-xs shadow-sm transition-all flex items-center space-x-1"
                    >
                      <MapPin className="w-3.5 h-3.5" />
                      <span>→ ARRIVED</span>
                    </button>
                  )}
                  {order.status !== 'DELIVERED' && (
                    <button
                      onClick={() => handleForceStatusChange('DELIVERED')}
                      className="py-2 px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold text-xs shadow-sm transition-all flex items-center space-x-1"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>→ DELIVERED</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Edit Fee & Budget */}
              <div>
                <p className="text-[10px] text-slate-500 font-bold uppercase mb-1.5">Edit Fee & Budget:</p>
                <div className="flex flex-wrap gap-2">
                  {order.isFreeDelivery ? (
                    <div className="py-2 px-3 rounded-xl bg-amber-100 border border-amber-300 text-amber-900 font-extrabold text-xs flex items-center space-x-1.5">
                      <span>🎁 Free Delivery (Reward Claimed - ৳0)</span>
                    </div>
                  ) : (
                    <button
                      onClick={() => { setAdminFeeInput(String(order.deliveryFee)); setAdminFeeReason(''); setShowAdminFeeModal(true); }}
                      className="py-2 px-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-extrabold text-xs shadow-sm transition-all flex items-center space-x-1"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                      <span>Update Delivery Fee (৳{order.deliveryFee})</span>
                    </button>
                  )}
                  <button
                    onClick={() => { setAdminCostInput(order.productCost !== undefined ? String(order.productCost) : ''); setShowAdminCostModal(true); }}
                    className="py-2 px-3 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-extrabold text-xs shadow-sm transition-all flex items-center space-x-1"
                  >
                    <DollarSign className="w-3.5 h-3.5" />
                    <span>Update Product Cost{order.productCost !== undefined ? ` (৳${order.productCost})` : ''}</span>
                  </button>
                  <button
                    onClick={() => {
                      setAdminDueAmountInput(order.duePayment ? String(order.duePayment.amount) : '');
                      setAdminDueNoteInput(order.duePayment?.note || '');
                      setShowAdminDueModal(true);
                    }}
                    className="py-2 px-3 rounded-xl bg-purple-900 hover:bg-purple-950 text-white font-extrabold text-xs shadow-sm transition-all flex items-center space-x-1"
                  >
                    <DollarSign className="w-3.5 h-3.5" />
                    <span>{order.duePayment ? `Edit Due Payment (৳${order.duePayment.amount})` : '+ Add Due Payment'}</span>
                  </button>
                </div>
              </div>

              {/* Direct Cancel (always visible unless already canceled) */}
              {order.status !== 'CANCELED' && (
                <div>
                  <p className="text-[10px] text-slate-500 font-bold uppercase mb-1.5">Danger Zone:</p>
                  <button
                    onClick={handleAdminDirectCancel}
                    className="py-2 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white font-extrabold text-xs shadow-sm transition-all flex items-center space-x-1.5"
                  >
                    <Ban className="w-3.5 h-3.5" />
                    <span>Cancel This Order Immediately</span>
                  </button>
                </div>
              )}

              {/* Super Admin Only: Delete Order Permanently */}
              {isSuperAdmin && (
                <div className="pt-2 border-t border-red-100">
                  <p className="text-[10px] text-red-700 font-extrabold uppercase mb-1.5 flex items-center space-x-1">
                    <ShieldAlert className="w-3 h-3" />
                    <span>Super Admin Only — Permanent Delete:</span>
                  </p>
                  <button
                    onClick={async () => {
                      const confirmed = await showConfirm(
                        '⚠️ Permanently Delete Order',
                        `Are you sure you want to PERMANENTLY DELETE Order #${order.id}? This cannot be undone. This is intended only for removing test/dummy orders.`,
                        'Yes, Delete Permanently',
                        'Cancel'
                      );
                      if (!confirmed) return;
                      await fallbackStore.deleteOrder(order.id);
                      onOrderDeleted?.(order.id);
                      showAlert('অর্ডার মুছে ফেলা হয়েছে', `Order #${order.id} permanently deleted.`, 'info');
                      onClose();
                    }}
                    className="py-2 px-4 rounded-xl bg-red-950 hover:bg-black text-white font-extrabold text-xs shadow-sm transition-all flex items-center space-x-1.5 border border-red-800"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>🗑 Permanently Delete This Order</span>
                  </button>
                  <p className="text-[10px] text-red-600 mt-1">Only use this to remove test orders. Actual order history should not be deleted.</p>
                </div>
              )}
            </div>
          </div>

          {/* Modal Footer */}
          <div className="p-4 border-t border-gray-100 bg-gray-50 flex justify-end">
            <button
              onClick={onClose}
              className="py-2.5 px-6 rounded-2xl bg-gray-200 hover:bg-gray-300 font-extrabold text-xs text-gray-800 transition-colors"
            >
              Close Details
            </button>
          </div>
        </div>
      </div>

      {/* Helper Assignment Modal */}
      {showAssignModal && (
        <AssignHelperModal
          order={order}
          onClose={() => setShowAssignModal(false)}
          onAssigned={() => setShowAssignModal(false)}
        />
      )}

      {/* Admin: Edit Delivery Fee Modal */}
      {showAdminFeeModal && (
        <div className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-3xl p-6 shadow-2xl space-y-4 animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-gray-900 flex items-center space-x-2">
                <Edit2 className="w-5 h-5 text-amber-600" />
                <span>Admin: Update Delivery Fee</span>
              </h3>
              <button onClick={() => setShowAdminFeeModal(false)} className="p-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 transition-all">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-gray-500">Current fee: <strong>৳{order.deliveryFee}</strong>. This update will be applied immediately and marked as Admin approved.</p>
            <form onSubmit={handleAdminSaveFee} className="space-y-3">
              <div>
                <label className="text-xs font-bold text-gray-700 block mb-1">New Delivery Fee (৳)</label>
                <input
                  type="number"
                  step="1"
                  value={adminFeeInput}
                  onChange={(e) => setAdminFeeInput(e.target.value)}
                  placeholder="e.g. 80"
                  className="w-full p-3 rounded-2xl border border-gray-200 font-bold text-sm outline-none focus:border-amber-500"
                  required
                  autoFocus
                />
              </div>
              <div>
                <label className="text-xs font-bold text-gray-700 block mb-1">Reason / Note (Optional)</label>
                <textarea
                  value={adminFeeReason}
                  onChange={(e) => setAdminFeeReason(e.target.value)}
                  placeholder="e.g. Adjusted due to long distance..."
                  className="w-full p-3 rounded-2xl border border-gray-200 text-xs h-16 outline-none focus:border-amber-500"
                />
              </div>
              <div className="flex space-x-2 pt-1">
                <button type="button" onClick={() => setShowAdminFeeModal(false)} className="flex-1 py-3 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 active:scale-95 font-bold text-xs transition-all">Cancel</button>
                <button type="submit" className="flex-1 py-3 rounded-2xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shadow-md">Save Fee</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin: Edit Product Cost / Budget Modal */}
      {showAdminCostModal && (
        <div className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-3xl p-6 shadow-2xl space-y-4 animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-gray-900 flex items-center space-x-2">
                <DollarSign className="w-5 h-5 text-purple-600" />
                <span>Admin: Update Product Cost</span>
              </h3>
              <button onClick={() => setShowAdminCostModal(false)} className="p-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 transition-all">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-gray-500">Current product cost: <strong>{order.productCost !== undefined ? `৳${order.productCost}` : 'Not set'}</strong>.</p>
            <form onSubmit={handleAdminSaveCost} className="space-y-3">
              <div>
                <label className="text-xs font-bold text-gray-700 block mb-1">Product Cost / Budget (৳)</label>
                <input
                  type="number"
                  step="0.01"
                  value={adminCostInput}
                  onChange={(e) => setAdminCostInput(e.target.value)}
                  placeholder="e.g. 450"
                  className="w-full p-3 rounded-2xl border border-gray-200 font-bold text-sm outline-none focus:border-purple-500"
                  required
                  autoFocus
                />
              </div>
              <div className="flex space-x-2 pt-1">
                <button type="button" onClick={() => setShowAdminCostModal(false)} className="flex-1 py-3 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 active:scale-95 font-bold text-xs transition-all">Cancel</button>
                <button type="submit" className="flex-1 py-3 rounded-2xl bg-purple-600 hover:bg-purple-700 text-white font-bold text-xs shadow-md">Save Cost</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin: Edit Order Items Modal */}
      {showAdminItemsModal && (
        <div className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-3xl p-6 shadow-2xl space-y-4 animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-gray-900 flex items-center space-x-2">
                <Edit2 className="w-5 h-5 text-purple-600" />
                <span>Admin: Edit Order Items</span>
              </h3>
              <button onClick={() => setShowAdminItemsModal(false)} className="p-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 transition-all">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-gray-500">
              Enter items (one per line). Format example: <strong>চাল (x2 kg)</strong> or <strong>দুধ (x1 L)</strong>.
            </p>
            <form onSubmit={handleAdminSaveItems} className="space-y-3">
              <div>
                <label className="text-xs font-bold text-gray-700 block mb-1">Items List (One item per line)</label>
                <textarea
                  rows={5}
                  value={editItemsInput}
                  onChange={(e) => setEditItemsInput(e.target.value)}
                  placeholder="Item 1 (x2)&#10;Item 2"
                  className="w-full p-3 rounded-2xl border border-gray-200 text-xs font-medium outline-none focus:border-purple-500 leading-relaxed"
                  required
                  autoFocus
                />
              </div>
              <div className="flex space-x-2 pt-1">
                <button type="button" onClick={() => setShowAdminItemsModal(false)} className="flex-1 py-3 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 active:scale-95 font-bold text-xs transition-all">Cancel</button>
                <button type="submit" className="flex-1 py-3 rounded-2xl bg-purple-900 hover:bg-purple-950 text-white font-bold text-xs shadow-md">Save Items</button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Admin: Two-Way / Return Delivery Settings Modal */}
      {showAdminTwoWayModal && (
        <div className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-3xl p-6 shadow-2xl space-y-4 animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-gray-900 flex items-center space-x-2">
                <Repeat className="w-5 h-5 text-indigo-600" />
                <span>Admin: Two-Way Delivery & Return Options</span>
              </h3>
              <button onClick={() => setShowAdminTwoWayModal(false)} className="p-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 transition-all">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-gray-500">
              Configure whether this order requires a return trip (Two-Way) and specify the return selection option or scheduled timing.
            </p>

            <form onSubmit={handleAdminSaveTwoWay} className="space-y-4">
              {/* Toggle Switch */}
              <div className="p-3.5 rounded-2xl bg-indigo-50/70 border border-indigo-200 flex items-center justify-between">
                <div>
                  <span className="text-xs font-black text-indigo-950 block">Two-Way Delivery (দ্বিমুখী অর্ডার)</span>
                  <span className="text-[11px] text-indigo-700 font-medium">হেলপার পার্সেল নিয়ে ফেরত আসবেন</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={adminTwoWayEnabled}
                  onClick={() => setAdminTwoWayEnabled(!adminTwoWayEnabled)}
                  className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors duration-200 focus:outline-none shrink-0 ${adminTwoWayEnabled ? 'bg-indigo-600' : 'bg-gray-300'
                    }`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-md transition-transform duration-200 ${adminTwoWayEnabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                  />
                </button>
              </div>

              {/* Two Way Options & Time Picker */}
              {adminTwoWayEnabled && (
                <div className="space-y-3 p-3.5 rounded-2xl bg-gray-50 border border-gray-200 animate-in fade-in duration-150">
                  <label className="text-xs font-extrabold text-gray-800 block">Return Selection Option (ফেরতের সময়সূচী অপশন)</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setAdminReturnWhen('now')}
                      className={`p-3 rounded-xl border text-left transition-all flex flex-col justify-between ${adminReturnWhen === 'now'
                          ? 'bg-indigo-600 border-indigo-600 text-white font-extrabold shadow-sm'
                          : 'bg-white border-gray-200 text-gray-700 font-bold hover:bg-gray-100'
                        }`}
                    >
                      <span className="text-xs flex items-center gap-1">⚡ Return Now</span>
                      <span className={`text-[10px] mt-1 ${adminReturnWhen === 'now' ? 'text-indigo-100' : 'text-gray-400'}`}>
                        তাত্ক্ষণিক ফেরত আসবেন
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setAdminReturnWhen('schedule')}
                      className={`p-3 rounded-xl border text-left transition-all flex flex-col justify-between ${adminReturnWhen === 'schedule'
                          ? 'bg-indigo-600 border-indigo-600 text-white font-extrabold shadow-sm'
                          : 'bg-white border-gray-200 text-gray-700 font-bold hover:bg-gray-100'
                        }`}
                    >
                      <span className="text-xs flex items-center gap-1">⏰ Scheduled Return</span>
                      <span className={`text-[10px] mt-1 ${adminReturnWhen === 'schedule' ? 'text-indigo-100' : 'text-gray-400'}`}>
                        নির্দিষ্ট সময়ে ফেরত
                      </span>
                    </button>
                  </div>

                  {adminReturnWhen === 'schedule' && (
                    <div className="space-y-1.5 pt-1 animate-in fade-in duration-150">
                      <label className="text-xs font-bold text-gray-700 flex items-center space-x-1">
                        <CalendarClock className="w-3.5 h-3.5 text-indigo-600" />
                        <span>Scheduled Return Date & Time (ফেরতের তারিখ ও সময়)</span>
                      </label>
                      <input
                        type="datetime-local"
                        value={adminDeliveryBackTimeInput}
                        onChange={(e) => setAdminDeliveryBackTimeInput(e.target.value)}
                        className="w-full p-3 rounded-xl border border-gray-200 font-bold text-xs outline-none focus:border-indigo-600 bg-white"
                        required
                      />
                    </div>
                  )}
                </div>
              )}

              <div className="flex space-x-2 pt-1">
                <button type="button" onClick={() => setShowAdminTwoWayModal(false)} className="flex-1 py-3 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 active:scale-95 font-bold text-xs transition-all">
                  Cancel
                </button>
                <button type="submit" className="flex-1 py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-md">
                  Save Two-Way Settings
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin: Edit Due Payment Modal */}
      {showAdminDueModal && (
        <div className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-3xl p-6 shadow-2xl space-y-4 animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-gray-900 flex items-center space-x-2">
                <DollarSign className="w-5 h-5 text-purple-700" />
                <span>Admin: Manage Due Payment</span>
              </h3>
              <button onClick={() => setShowAdminDueModal(false)} className="p-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 transition-all">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-gray-500">
              {order.duePayment ? 'Edit or remove due payment for this completed order.' : 'Add due payment for this completed order to carry over to customer\'s next order.'}
            </p>
            <form onSubmit={handleAdminSaveDue} className="space-y-3">
              <div>
                <label className="text-xs font-bold text-gray-700 block mb-1">Due Amount (৳) *</label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={adminDueAmountInput}
                  onChange={(e) => setAdminDueAmountInput(e.target.value)}
                  placeholder="e.g. 50 (০ দিলে বাকি মুছে যাবে)"
                  className="w-full p-3 rounded-2xl border border-gray-200 font-bold text-sm outline-none focus:border-purple-600"
                  required
                  autoFocus
                />
              </div>
              <div>
                <label className="text-xs font-bold text-gray-700 block mb-1">Reason / Note for Customer *</label>
                <textarea
                  value={adminDueNoteInput}
                  onChange={(e) => setAdminDueNoteInput(e.target.value)}
                  placeholder="e.g. Remaining item cost from shop..."
                  className="w-full p-3 rounded-2xl border border-gray-200 text-xs h-20 outline-none focus:border-purple-600"
                  required
                />
              </div>
              <div className="flex space-x-2 pt-1">
                {order.duePayment && (
                  <button
                    type="button"
                    onClick={handleAdminRemoveDue}
                    className="py-3 px-3 rounded-2xl bg-red-50 hover:bg-red-100 text-red-700 font-bold text-xs"
                  >
                    Delete
                  </button>
                )}
                <button type="button" onClick={() => setShowAdminDueModal(false)} className="flex-1 py-3 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 active:scale-95 font-bold text-xs transition-all">Cancel</button>
                <button type="submit" className="flex-1 py-3 rounded-2xl bg-purple-700 hover:bg-purple-800 text-white font-bold text-xs shadow-md">Save Due</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin: Address Edit Map Picker Modal */}
      {activeMapPicker && (
        <MapPickerModal
          isOpen={activeMapPicker !== null}
          onClose={() => setActiveMapPicker(null)}
          title={activeMapPicker === 'pickup' ? 'Edit Pickup Location' : 'Edit Delivery Location'}
          initialLocation={activeMapPicker === 'pickup' ? order.pickupLocation : order.deliveryLocation}
          modalType={activeMapPicker}
          onSelectLocation={(loc) => handleAdminSaveAddress(activeMapPicker, loc)}
        />
      )}

      {/* Admin: Change Service Type Modal */}
      {showAdminServiceModal && (
        <div className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-3xl p-6 shadow-2xl space-y-4 animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-gray-900 flex items-center space-x-2">
                <Edit2 className="w-5 h-5 text-purple-700" />
                <span>Change Service Type</span>
              </h3>
              <button onClick={() => setShowAdminServiceModal(false)} className="p-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 transition-all">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-gray-500">
              Select a new service type for this request. The change will be recorded in the order history.
            </p>
            <form onSubmit={handleAdminSaveService} className="space-y-3">
              {/* Dropdown from admin-configured services */}
              {(() => {
                const services = fallbackStore.pricingSettings.services || [];
                return services.length > 0 ? (
                  <div>
                    <label className="text-xs font-bold text-gray-700 block mb-2">Select Service *</label>
                    <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto pr-1">
                      {services.map((svc) => (
                        <button
                          key={svc}
                          type="button"
                          onClick={() => setAdminServiceInput(svc)}
                          className={`p-2.5 rounded-xl text-xs font-bold text-left border transition-all ${adminServiceInput === svc
                              ? 'bg-purple-600 border-purple-600 text-white shadow-sm'
                              : 'bg-white border-gray-200 text-gray-700 hover:bg-purple-50 hover:border-purple-300'
                            }`}
                        >
                          {svc}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null;
              })()}
              {/* Free-text fallback / override */}
              <div>
                <label className="text-xs font-bold text-gray-700 block mb-1">
                  {(fallbackStore.pricingSettings.services || []).length > 0
                    ? 'Or type a custom service:'
                    : 'Service Type *'}
                </label>
                <input
                  type="text"
                  value={adminServiceInput}
                  onChange={(e) => setAdminServiceInput(e.target.value)}
                  placeholder="e.g. Shopping, Parcel Delivery..."
                  className="w-full p-3 rounded-2xl border border-gray-200 font-bold text-sm outline-none focus:border-purple-600 transition-colors"
                  autoFocus={(fallbackStore.pricingSettings.services || []).length === 0}
                />
              </div>
              {adminServiceInput.trim() && (
                <div className="flex items-center space-x-2 p-2.5 rounded-xl bg-purple-50 border border-purple-100">
                  <span className="text-[11px] text-purple-700 font-bold">Selected:</span>
                  <span className="text-xs font-black text-purple-950">{adminServiceInput.trim()}</span>
                </div>
              )}
              <div className="flex space-x-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowAdminServiceModal(false)}
                  className="flex-1 py-3 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 active:scale-95 font-bold text-xs transition-all"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!adminServiceInput.trim()}
                  className="flex-1 py-3 rounded-2xl bg-purple-700 hover:bg-purple-800 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-xs shadow-md transition-all"
                >
                  Save Service Type
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin: Set Pickup Address Modal */}
      {showAdminPickupModal && (
        <div className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150">
          <div className="w-full max-w-lg bg-white rounded-3xl p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto border border-amber-200">
            <div className="flex items-center justify-between pb-2 border-b border-gray-100">
              <div className="flex items-center space-x-2">
                <div className="w-8 h-8 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center font-bold">
                  <MapPin className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="font-extrabold text-base text-gray-900">Set Pickup Location</h3>
                  <p className="text-[11px] text-gray-500">পিকআপ লোকেশন যুক্ত বা সংশোধন করুন</p>
                </div>
              </div>
              <button
                onClick={() => setShowAdminPickupModal(false)}
                className="p-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-500 hover:text-gray-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Quick Action: Open Interactive Map */}
            <div className="p-3.5 rounded-2xl bg-gradient-to-r from-emerald-50 to-teal-50 border border-emerald-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Compass className="w-5 h-5 text-emerald-700 shrink-0" />
                <div>
                  <p className="text-xs font-bold text-emerald-950">ইন্টারেক্টিভ ম্যাপ থেকে পয়েন্ট করতে চান?</p>
                  <p className="text-[11px] text-emerald-800">ম্যাপে পিন ড্র্যাগ করে নিখুঁত লোকেশন নির্বাচন করুন</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowAdminPickupModal(false);
                  setActiveMapPicker('pickup');
                }}
                className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs shrink-0 flex items-center gap-1 shadow-sm transition-all active:scale-95"
              >
                <MapPin className="w-3.5 h-3.5" />
                <span>ম্যাপে পয়েন্ট করুন</span>
              </button>
            </div>

            {/* Mode Switcher Tabs */}
            <div className="grid grid-cols-2 p-1 bg-gray-100 rounded-2xl">
              <button
                type="button"
                onClick={() => setPickupInputMode('shop')}
                className={`py-2 text-xs font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 ${pickupInputMode === 'shop'
                    ? 'bg-white text-amber-900 shadow-sm'
                    : 'text-gray-500 hover:text-gray-800'
                  }`}
              >
                <Store className="w-3.5 h-3.5" />
                <span>দোকান নির্বাচন (Registered Shop)</span>
              </button>
              <button
                type="button"
                onClick={() => setPickupInputMode('manual')}
                className={`py-2 text-xs font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 ${pickupInputMode === 'manual'
                    ? 'bg-white text-amber-900 shadow-sm'
                    : 'text-gray-500 hover:text-gray-800'
                  }`}
              >
                <Edit2 className="w-3.5 h-3.5" />
                <span>কাস্টম ঠিকানা (Manual Input)</span>
              </button>
            </div>

            <form onSubmit={handleAdminSaveManualPickup} className="space-y-4">
              {pickupInputMode === 'shop' ? (
                <div className="space-y-3">
                  {/* Shop Search Input */}
                  <div>
                    <label className="text-xs font-bold text-gray-700 block mb-1">
                      তালিকা থেকে দোকান বা স্টোর খুঁজুন
                    </label>
                    <input
                      type="text"
                      value={shopSearchFilter}
                      onChange={(e) => setShopSearchFilter(e.target.value)}
                      placeholder="দোকানের নাম বা ঠিকানা দিয়ে সার্চ করুন..."
                      className="w-full p-2.5 rounded-xl border border-gray-200 text-xs font-medium outline-none focus:border-amber-500"
                    />
                  </div>

                  {/* Shop Selection List */}
                  <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1 border border-gray-100 rounded-2xl p-2 bg-gray-50/50">
                    {Array.from(fallbackStore.shops.values())
                      .filter((s) => {
                        if (!shopSearchFilter.trim()) return true;
                        const q = shopSearchFilter.toLowerCase();
                        return (
                          s.name?.toLowerCase().includes(q) ||
                          s.location?.address?.toLowerCase().includes(q) ||
                          s.type?.toLowerCase().includes(q)
                        );
                      })
                      .map((s) => {
                        const isSelected = adminSelectedShopId === s.id;
                        return (
                          <div
                            key={s.id}
                            onClick={() => setAdminSelectedShopId(s.id)}
                            className={`p-2.5 rounded-xl border cursor-pointer transition-all flex items-start justify-between gap-2 ${isSelected
                                ? 'bg-amber-50 border-amber-500 text-amber-950 shadow-xs'
                                : 'bg-white border-gray-200 hover:bg-gray-100 text-gray-800'
                              }`}
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-black truncate flex items-center gap-1.5">
                                <Store className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                <span>{s.name}</span>
                                {s.type && (
                                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-800">
                                    {s.type}
                                  </span>
                                )}
                              </p>
                              <p className="text-[11px] text-gray-600 truncate mt-0.5">
                                📍 {s.location?.address || 'Address not listed'}
                              </p>
                            </div>
                            {isSelected && (
                              <span className="w-5 h-5 rounded-full bg-amber-600 text-white flex items-center justify-center text-xs font-black shrink-0">
                                ✓
                              </span>
                            )}
                          </div>
                        );
                      })}
                    {Array.from(fallbackStore.shops.values()).length === 0 && (
                      <p className="text-xs text-gray-400 p-3 text-center">কোনো রেজিস্টার্ড দোকান পাওয়া যায়নি।</p>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div>
                    <label className="text-xs font-bold text-gray-700 block mb-1">
                      পিকআপ ঠিকানা / এলাকা (Pickup Address) *
                    </label>
                    <input
                      type="text"
                      value={adminPickupAddressText}
                      onChange={(e) => setAdminPickupAddressText(e.target.value)}
                      placeholder="যেমন: মিরপুর ১০ ফল পট্টি, ঢাকা"
                      className="w-full p-3 rounded-2xl border border-gray-200 text-sm font-semibold outline-none focus:border-amber-600"
                      required
                    />
                  </div>
                  <div>
                    <label className="text-xs font-bold text-gray-700 block mb-1">
                      অতিরিক্ত তথ্য / ল্যান্ডমার্ক (Optional Details)
                    </label>
                    <input
                      type="text"
                      value={adminPickupDetailsText}
                      onChange={(e) => setAdminPickupDetailsText(e.target.value)}
                      placeholder="যেমন: দোকান নং ১২, মেইন রোডের পাশে"
                      className="w-full p-3 rounded-2xl border border-gray-200 text-xs font-medium outline-none focus:border-amber-600"
                    />
                  </div>
                </div>
              )}

              <div className="flex space-x-2 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setShowAdminPickupModal(false)}
                  className="flex-1 py-3 rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-xs transition-all active:scale-95"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 py-3 rounded-2xl bg-amber-600 hover:bg-amber-700 text-white font-extrabold text-xs shadow-md transition-all active:scale-95 flex items-center justify-center gap-1.5"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  <span>Save Pickup Location</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Fullscreen Interactive Map Modal */}
      {showFullMapModal && order && (
        <HelperOrderMapModal
          isOpen={showFullMapModal}
          onClose={() => setShowFullMapModal(false)}
          order={order}
          helperLocation={helperLocation}
          shops={Array.from(fallbackStore.shops.values())}
          shopOrders={fallbackStore.getShopOrdersForOrder(order.id)}
        />
      )}

      {/* Admin Store Order Details Modal */}
      {selectedShopOrderId && (
        <AdminStoreOrderDetailsModal
          shopOrderId={selectedShopOrderId}
          onClose={() => setSelectedShopOrderId(null)}
        />
      )}
    </>
  );
};
