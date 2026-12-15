'use client';

import React, { useState } from 'react';
import { StoreApplication } from '@/types';
import { fallbackStore } from '@/lib/firebase';
import { parseStoreTypes, resolveStoreTypeValue } from '@/lib/pricing';
import { useModal } from '../CustomModal';
import {
  X,
  Store,
  MapPin,
  Phone,
  User,
  Calendar,
  Edit,
  Trash2,
  ExternalLink,
  MessageSquare,
  CheckCircle,
  XCircle,
  Ban,
  Save,
  Globe,
  Percent,
  FileText,
  Mail,
  Clock,
  AlertTriangle,
  Upload,
  Image as ImageIcon,
  CreditCard,
  Building2,
  Copy,
  Check,
} from 'lucide-react';
import { compressImage, uploadImageIfInline, IMAGE_UPLOAD_FAILED_MESSAGE } from '@/lib/imageUtils';
import { ShopZoneSelector } from './ShopZoneSelector';
import { GLOBAL_ZONE_ID, getShopAssignedZoneIds } from '@/lib/geofenceUtils';

interface AdminStoreAppDetailsModalProps {
  application: StoreApplication;
  onClose: () => void;
  onSaved: () => void;
}

type ViewMode = 'VIEW' | 'EDIT';

export const AdminStoreAppDetailsModal: React.FC<AdminStoreAppDetailsModalProps> = ({
  application,
  onClose,
  onSaved,
}) => {
  const { showAlert, showConfirm } = useModal();
  const [mode, setMode] = useState<ViewMode>('VIEW');

  // Admin-configurable store types (same source as the store application form)
  const storeTypes = parseStoreTypes(fallbackStore.pricingSettings.storeTypes);

  // Edit form fields
  const [storeName, setStoreName] = useState(application.storeName);
  const [storeType, setStoreType] = useState(() => resolveStoreTypeValue(application.storeType, storeTypes));
  const [storeDescription, setStoreDescription] = useState(application.storeDescription || '');
  const [ownerName, setOwnerName] = useState(application.ownerName);
  const [ownerWhatsapp, setOwnerWhatsapp] = useState(application.ownerWhatsapp);
  const [managerName, setManagerName] = useState(application.managerName);
  const [managerWhatsapp, setManagerWhatsapp] = useState(application.managerWhatsapp);
  const [commissionPercent, setCommissionPercent] = useState<number | string>(application.commissionPercent);
  const [reviewNote, setReviewNote] = useState(application.reviewNote || '');
  const [status, setStatus] = useState<StoreApplication['status']>(application.status);
  const [locationAddress, setLocationAddress] = useState(application.location?.address || '');
  const [locationLat, setLocationLat] = useState<string>(application.location?.lat?.toString() || '');
  const [locationLng, setLocationLng] = useState<string>(application.location?.lng?.toString() || '');
  const [photoUrl, setPhotoUrl] = useState(application.photoUrl || '');
  const [bkashNumber, setBkashNumber] = useState(application.bkashNumber || '');
  const [bkashType, setBkashType] = useState<'Personal' | 'Merchant'>(application.bkashType || 'Personal');
  const [nagadNumber, setNagadNumber] = useState(application.nagadNumber || '');
  const [nagadType, setNagadType] = useState<'Personal' | 'Merchant'>(application.nagadType || 'Personal');
  const [bankName, setBankName] = useState(application.bankName || '');
  const [bankAccountName, setBankAccountName] = useState(application.bankAccountName || '');
  const [bankAccountNumber, setBankAccountNumber] = useState(application.bankAccountNumber || '');
  const [bankBranch, setBankBranch] = useState(application.bankBranch || '');
  const allowedAreas = fallbackStore.pricingSettings.allowedDeliveryAreas || [];
  const [assignedZoneIds, setAssignedZoneIds] = useState<string[]>(() =>
    getShopAssignedZoneIds(application)
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyToClipboard = (text: string, key: string) => {
    if (!text) return;
    navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const photoFileInputRef = React.useRef<HTMLInputElement>(null);

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showAlert('ভুল ফাইল', 'অনুগ্রহ করে একটি ছবি ফাইল নির্বাচন করুন।', 'warning');
      return;
    }
    try {
      const compressed = await compressImage(file, 600, 600, 0.8);
      setPhotoUrl(compressed);
    } catch {
      showAlert('ব্যর্থ', 'ছবি প্রসেস করতে ব্যর্থ হয়েছে।', 'error');
    }
  };

  const [saving, setSaving] = useState(false);

  const ownerWaNum = application.ownerWhatsapp?.replace(/[^0-9]/g, '') || '';
  const ownerWhatsappUrl = ownerWaNum
    ? `https://wa.me/${ownerWaNum.startsWith('88') ? ownerWaNum : '88' + ownerWaNum}`
    : null;

  const managerWaNum = application.managerWhatsapp?.replace(/[^0-9]/g, '') || '';
  const managerWhatsappUrl = managerWaNum
    ? `https://wa.me/${managerWaNum.startsWith('88') ? managerWaNum : '88' + managerWaNum}`
    : null;

  const googleMapsUrl =
    typeof application.location?.lat === 'number' && typeof application.location?.lng === 'number'
      ? `https://www.google.com/maps/search/?api=1&query=${application.location.lat},${application.location.lng}`
      : null;

  const statusColors: Record<StoreApplication['status'], string> = {
    PENDING: 'bg-amber-100 text-amber-800 border-amber-200',
    APPROVED: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    REJECTED: 'bg-red-100 text-red-800 border-red-200',
    CANCELED: 'bg-gray-100 text-gray-700 border-gray-200',
  };

  const handleApprove = async () => {
    const confirmed = await showConfirm(
      'স্টোর অনুমোদন',
      `"${application.storeName}" দোকানটি অনুমোদন করবেন? এটি স্বয়ংক্রিয়ভাবে দোকানের তালিকায় যুক্ত হবে।`,
      'হ্যাঁ, অনুমোদন করুন',
      'বাতিল'
    );
    if (!confirmed) return;
    await fallbackStore.updateStoreApp(application.id, {
      isGlobal: assignedZoneIds.length === 0,
      areaId: assignedZoneIds.length === 0 ? GLOBAL_ZONE_ID : assignedZoneIds[0],
      areaIds: assignedZoneIds.length === 0 ? [GLOBAL_ZONE_ID] : assignedZoneIds,
    });
    await fallbackStore.approveStoreApp(application.id);
    showAlert('অনুমোদন সম্পন্ন', `"${application.storeName}" অনুমোদিত হয়েছে।`, 'success');
    onSaved();
    onClose();
  };

  const handleReject = async () => {
    const confirmed = await showConfirm(
      'স্টোর প্রত্যাখ্যান',
      `"${application.storeName}" দোকানটির আবেদন প্রত্যাখ্যান করবেন?`,
      'হ্যাঁ, প্রত্যাখ্যান করুন',
      'বাতিল'
    );
    if (!confirmed) return;
    await fallbackStore.rejectStoreApp(application.id, reviewNote);
    showAlert('প্রত্যাখ্যান সম্পন্ন', `"${application.storeName}" এর আবেদন প্রত্যাখ্যাত হয়েছে।`, 'info');
    onSaved();
    onClose();
  };

  const handleDelete = async () => {
    const confirmed = await showConfirm(
      'আবেদন ডিলিট নিশ্চিতকরণ',
      `"${application.storeName}" এর আবেদনটি সম্পূর্ণরূপে মুছে ফেলবেন? এটি পূর্বাবস্থায় ফেরানো যাবে না।`,
      'হ্যাঁ, ডিলিট করুন',
      'বাতিল'
    );
    if (!confirmed) return;
    await fallbackStore.deleteStoreApp(application.id);
    showAlert('সফল', 'স্টোর আবেদনটি মুছে ফেলা হয়েছে।', 'success');
    onSaved();
    onClose();
  };

  const handleBlock = async () => {
    const confirmed = await showConfirm(
      'অ্যাকাউন্ট ব্লক',
      `"${application.ownerName}" (${application.userName}) এর অ্যাকাউন্ট ব্লক করবেন? এতে তাদের স্টোর অ্যাক্সেস বন্ধ হয়ে যাবে।`,
      'হ্যাঁ, ব্লক করুন',
      'বাতিল'
    );
    if (!confirmed) return;
    const reason = 'Store application violation — blocked by admin.';
    await fallbackStore.blockStoreUser(application.userId, reason);
    // Also reject the application
    await fallbackStore.rejectStoreApp(application.id, 'Account blocked by admin.');
    showAlert('ব্লক সম্পন্ন', `"${application.ownerName}" এর অ্যাকাউন্ট ব্লক করা হয়েছে।`, 'warning');
    onSaved();
    onClose();
  };

  const handleSaveEdit = async () => {
    if (!storeName.trim() || !ownerName.trim() || !ownerWhatsapp.trim()) {
      showAlert('Error', 'Store name, owner name, and owner WhatsApp are required.', 'error');
      return;
    }
    setSaving(true);
    // A newly picked photo is still a data: URL; it goes to Storage first.
    let savedPhotoUrl: string | undefined;
    try {
      savedPhotoUrl = await uploadImageIfInline(photoUrl.trim() || undefined, 'applications');
      if (savedPhotoUrl !== (photoUrl.trim() || undefined)) setPhotoUrl(savedPhotoUrl || '');
    } catch (err) {
      console.warn('Store application photo upload failed:', err);
      showAlert('Error', IMAGE_UPLOAD_FAILED_MESSAGE, 'error');
      setSaving(false);
      return;
    }
    try {
      await fallbackStore.updateStoreApp(application.id, {
        storeName: storeName.trim(),
        storeType: storeType.trim(),
        storeDescription: storeDescription.trim(),
        ownerName: ownerName.trim(),
        ownerWhatsapp: ownerWhatsapp.trim(),
        managerName: managerName.trim(),
        managerWhatsapp: managerWhatsapp.trim(),
        commissionPercent: Number(commissionPercent) || 0,
        reviewNote: reviewNote.trim(),
        status,
        location: {
          ...application.location,
          address: locationAddress.trim(),
          lat: locationLat ? parseFloat(locationLat) : application.location?.lat,
          lng: locationLng ? parseFloat(locationLng) : application.location?.lng,
        },
        photoUrl: savedPhotoUrl,
        bkashNumber: bkashNumber.trim() || undefined,
        bkashType: bkashNumber.trim() ? bkashType : undefined,
        nagadNumber: nagadNumber.trim() || undefined,
        nagadType: nagadNumber.trim() ? nagadType : undefined,
        bankName: bankName.trim() || undefined,
        bankAccountName: bankAccountName.trim() || undefined,
        bankAccountNumber: bankAccountNumber.trim() || undefined,
        bankBranch: bankBranch.trim() || undefined,
        isGlobal: assignedZoneIds.length === 0,
        areaId: assignedZoneIds.length === 0 ? GLOBAL_ZONE_ID : assignedZoneIds[0],
        areaIds: assignedZoneIds.length === 0 ? [GLOBAL_ZONE_ID] : assignedZoneIds,
      });
      showAlert('সফল', 'স্টোর আবেদনের তথ্য আপডেট হয়েছে।', 'success');
      onSaved();
      onClose();
    } catch {
      showAlert('Error', 'Update failed. Please try again.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const InfoRow = ({ label, value, mono = false }: { label: string; value: React.ReactNode; mono?: boolean }) => (
    <div>
      <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider block">{label}</span>
      <span className={`text-sm font-extrabold text-gray-900 block mt-0.5 ${mono ? 'font-mono' : ''}`}>{value || <span className="text-gray-300 font-medium">—</span>}</span>
    </div>
  );

  return (
    <div className="fixed inset-0 z-[999] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200">
      <div className="w-full max-w-2xl bg-white rounded-3xl shadow-2xl overflow-hidden relative animate-in zoom-in-95 duration-200 flex flex-col max-h-[92vh]">

        {/* Header */}
        <div className="bg-gradient-to-r from-orange-600 via-orange-500 to-amber-500 text-white p-5 relative shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="absolute top-4 right-4 p-2 rounded-full bg-rose-500/80 hover:bg-rose-600 text-white transition-all shadow-sm"
          >
            <X className="w-5 h-5" />
          </button>

          <div className="flex items-start space-x-3.5 pr-10">
            <div className="w-12 h-12 rounded-2xl bg-white/20 backdrop-blur-md border border-white/25 flex items-center justify-center shrink-0 shadow-inner">
              <Store className="w-6 h-6 text-white" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 mb-1 flex-wrap">
                <span className="inline-block px-2.5 py-0.5 rounded-full bg-white/20 border border-white/25 text-white text-[10px] font-extrabold uppercase tracking-wider">
                  {application.storeType}
                </span>
                <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-extrabold border ${statusColors[application.status]}`}>
                  {application.status}
                </span>
              </div>
              <h3 className="text-xl font-black text-white leading-tight truncate">{application.storeName}</h3>
              <p className="text-xs text-orange-100 mt-0.5">
                App ID: <span className="font-mono text-orange-200">{application.id}</span>
                {' · '}
                <span>{new Date(application.createdAt).toLocaleDateString()}</span>
              </p>
            </div>
          </div>

          {/* Mode toggle tabs */}
          <div className="flex gap-1.5 mt-4 bg-black/20 rounded-2xl p-1 w-fit">
            <button
              type="button"
              onClick={() => setMode('VIEW')}
              className={`px-4 py-1.5 rounded-xl text-xs font-extrabold transition-all ${mode === 'VIEW' ? 'bg-white text-orange-700 shadow' : 'text-white/80 hover:text-white'}`}
            >
              Details
            </button>
            <button
              type="button"
              onClick={() => setMode('EDIT')}
              className={`px-4 py-1.5 rounded-xl text-xs font-extrabold transition-all flex items-center gap-1.5 ${mode === 'EDIT' ? 'bg-white text-orange-700 shadow' : 'text-white/80 hover:text-white'}`}
            >
              <Edit className="w-3.5 h-3.5" />
              Edit
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">

          {mode === 'VIEW' ? (
            <>
              {/* Store Profile Photo Card */}
              <div className="bg-orange-50/60 rounded-2xl p-4 border border-orange-100 space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-black text-orange-700 uppercase tracking-wider flex items-center gap-1.5">
                    <ImageIcon className="w-3.5 h-3.5" /> Store Profile Photo
                  </h4>
                  <button
                    type="button"
                    onClick={() => setMode('EDIT')}
                    className="text-[11px] font-bold text-orange-700 hover:text-orange-900 flex items-center gap-1 bg-white px-2.5 py-1 rounded-lg border border-orange-200/80 shadow-xs cursor-pointer"
                  >
                    <Edit className="w-3 h-3" />
                    <span>{photoUrl ? 'ছবি পরিবর্তন করুন' : 'ছবি যোগ করুন'}</span>
                  </button>
                </div>
                {photoUrl ? (
                  <div className="w-full h-44 rounded-2xl overflow-hidden border border-orange-200 bg-gray-50 relative shadow-sm">
                    <img
                      src={photoUrl}
                      alt={application.storeName}
                      className="w-full h-full object-cover"
                    />
                  </div>
                ) : (
                  <div className="p-4 rounded-xl border border-dashed border-orange-200 text-center bg-white/60">
                    <p className="text-xs text-gray-500 font-medium">কোনো ছবি আপলোড করা হয়নি।</p>
                  </div>
                )}
              </div>

              {/* Store Info */}
              <div className="bg-orange-50/60 rounded-2xl p-4 border border-orange-100 space-y-3">
                <h4 className="text-xs font-black text-orange-700 uppercase tracking-wider flex items-center gap-1.5">
                  <Store className="w-3.5 h-3.5" /> Store Info
                </h4>
                <div className="grid grid-cols-2 gap-3">
                  <InfoRow label="Store Name" value={application.storeName} />
                  <InfoRow label="Store Type" value={application.storeType} />
                </div>
                {application.storeDescription && (
                  <div className="bg-white rounded-xl p-3 border border-orange-100">
                    <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider block mb-1">Store Description</span>
                    <p className="text-xs text-gray-700 font-medium leading-relaxed">{application.storeDescription}</p>
                  </div>
                )}
                <div className="flex items-center gap-3">
                  <div className="flex-1">
                    <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider block">Commission</span>
                    <span className="text-2xl font-black text-emerald-700">{application.commissionPercent !== undefined && application.commissionPercent !== null ? `${application.commissionPercent}%` : '—'}</span>
                  </div>
                  {application.commissionPercent !== undefined && application.commissionPercent !== null && (
                    <span className="text-xs text-gray-500 font-medium">of product cost per order</span>
                  )}
                </div>
              </div>

              {/* Owner & Manager */}
              <div className="bg-gray-50 rounded-2xl p-4 border border-gray-100 space-y-3">
                <h4 className="text-xs font-black text-gray-500 uppercase tracking-wider flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-orange-600" /> Owner & Manager
                </h4>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <InfoRow label="Owner Name" value={application.ownerName} />
                    <div className="flex items-center gap-2 mt-1">
                      <span className="text-xs font-extrabold text-emerald-700 font-mono">{application.ownerWhatsapp}</span>
                      {ownerWhatsappUrl && (
                        <a href={ownerWhatsappUrl} target="_blank" rel="noopener noreferrer"
                          className="px-2 py-0.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-[10px] flex items-center gap-1 shadow-sm transition-all">
                          <MessageSquare className="w-3 h-3" />
                          Chat
                        </a>
                      )}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <InfoRow label="Manager Name" value={application.managerName} />
                    <div className="flex items-center gap-2 mt-1">
                      <span className="text-xs font-extrabold text-emerald-700 font-mono">{application.managerWhatsapp}</span>
                      {managerWhatsappUrl && (
                        <a href={managerWhatsappUrl} target="_blank" rel="noopener noreferrer"
                          className="px-2 py-0.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-[10px] flex items-center gap-1 shadow-sm transition-all">
                          <MessageSquare className="w-3 h-3" />
                          Chat
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Applicant Info */}
              <div className="bg-purple-50/60 rounded-2xl p-4 border border-purple-100 space-y-3">
                <h4 className="text-xs font-black text-purple-700 uppercase tracking-wider flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5" /> Applicant (Platform User)
                </h4>
                <div className="grid grid-cols-2 gap-3">
                  <InfoRow label="Display Name" value={application.userName} />
                  <InfoRow label="Email" value={application.userEmail} />
                  <InfoRow label="User ID" value={application.userId} mono />
                </div>
              </div>

              {/* Banking & Disbursement Accounts */}
              <div className="bg-emerald-50/60 rounded-2xl p-4 border border-emerald-100 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-black text-emerald-800 uppercase tracking-wider flex items-center gap-1.5">
                    <CreditCard className="w-3.5 h-3.5" /> Banking & Payout Accounts (পেমেন্ট একাউন্ট)
                  </h4>
                  <button
                    type="button"
                    onClick={() => setMode('EDIT')}
                    className="text-[10px] font-bold text-emerald-700 hover:text-emerald-900 flex items-center gap-1 bg-white px-2 py-0.5 rounded-lg border border-emerald-200/80 shadow-2xs cursor-pointer"
                  >
                    <Edit className="w-3 h-3" />
                    <span>Edit</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {/* bKash */}
                  <div className="p-2.5 rounded-xl bg-white border border-emerald-100">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-extrabold text-pink-700 flex items-center gap-1">
                        <span className="w-2 h-2 rounded-full bg-pink-600"></span>
                        bKash ({application.bkashType || 'Personal'})
                      </span>
                      {application.bkashNumber && (
                        <button
                          type="button"
                          onClick={() => copyToClipboard(application.bkashNumber!, 'bkash')}
                          className="text-[10px] text-gray-500 hover:text-gray-800 flex items-center gap-1 cursor-pointer"
                        >
                          {copiedKey === 'bkash' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                          <span>{copiedKey === 'bkash' ? 'Copied' : 'Copy'}</span>
                        </button>
                      )}
                    </div>
                    <span className="font-mono font-black text-sm text-gray-900 block mt-1">
                      {application.bkashNumber || <span className="text-gray-300 font-sans text-xs">Not added</span>}
                    </span>
                  </div>

                  {/* Nagad */}
                  <div className="p-2.5 rounded-xl bg-white border border-emerald-100">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-extrabold text-orange-700 flex items-center gap-1">
                        <span className="w-2 h-2 rounded-full bg-orange-600"></span>
                        Nagad ({application.nagadType || 'Personal'})
                      </span>
                      {application.nagadNumber && (
                        <button
                          type="button"
                          onClick={() => copyToClipboard(application.nagadNumber!, 'nagad')}
                          className="text-[10px] text-gray-500 hover:text-gray-800 flex items-center gap-1 cursor-pointer"
                        >
                          {copiedKey === 'nagad' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                          <span>{copiedKey === 'nagad' ? 'Copied' : 'Copy'}</span>
                        </button>
                      )}
                    </div>
                    <span className="font-mono font-black text-sm text-gray-900 block mt-1">
                      {application.nagadNumber || <span className="text-gray-300 font-sans text-xs">Not added</span>}
                    </span>
                  </div>
                </div>

                {/* Bank Account */}
                <div className="p-3 rounded-xl bg-white border border-emerald-100 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-extrabold text-blue-900 flex items-center gap-1">
                      <Building2 className="w-3.5 h-3.5 text-blue-600" />
                      Bank Account
                    </span>
                    {application.bankAccountNumber && (
                      <button
                        type="button"
                        onClick={() => copyToClipboard(application.bankAccountNumber!, 'bank')}
                        className="text-[10px] text-gray-500 hover:text-gray-800 flex items-center gap-1 cursor-pointer"
                      >
                        {copiedKey === 'bank' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedKey === 'bank' ? 'Copied' : 'Copy A/C'}</span>
                      </button>
                    )}
                  </div>
                  {application.bankName || application.bankAccountNumber ? (
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div>
                        <span className="text-[10px] text-gray-400 font-bold uppercase block">Bank Name</span>
                        <span className="font-bold text-gray-900">{application.bankName || '—'}</span>
                      </div>
                      <div>
                        <span className="text-[10px] text-gray-400 font-bold uppercase block">A/C Name</span>
                        <span className="font-bold text-gray-900">{application.bankAccountName || '—'}</span>
                      </div>
                      <div>
                        <span className="text-[10px] text-gray-400 font-bold uppercase block">A/C Number</span>
                        <span className="font-mono font-black text-gray-900">{application.bankAccountNumber || '—'}</span>
                      </div>
                      <div>
                        <span className="text-[10px] text-gray-400 font-bold uppercase block">Branch</span>
                        <span className="font-bold text-gray-900">{application.bankBranch || '—'}</span>
                      </div>
                    </div>
                  ) : (
                    <span className="text-gray-300 text-xs font-medium">Bank details not added</span>
                  )}
                </div>
              </div>

              {/* Location */}
              <div className="bg-gray-50 rounded-2xl p-4 border border-gray-100 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-black text-gray-500 uppercase tracking-wider flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-orange-600" /> Store Location
                  </h4>
                  {googleMapsUrl && (
                    <a href={googleMapsUrl} target="_blank" rel="noopener noreferrer"
                      className="text-xs font-extrabold text-purple-700 hover:text-purple-900 flex items-center gap-1 underline">
                      <Globe className="w-3.5 h-3.5" />
                      Google Maps
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
                <p className="text-xs font-semibold text-gray-800 leading-relaxed bg-white p-3 rounded-xl border border-gray-200/80">
                  {application.location?.address || 'No location address recorded'}
                </p>
                {typeof application.location?.lat === 'number' && typeof application.location?.lng === 'number' && (
                  <div className="flex items-center gap-2 text-[11px] text-gray-500 font-mono">
                    <span className="font-bold text-gray-400">Coordinates:</span>
                    <span className="bg-purple-50 text-purple-800 px-2 py-0.5 rounded-md font-semibold border border-purple-100">
                      {application.location.lat.toFixed(5)}, {application.location.lng.toFixed(5)}
                    </span>
                  </div>
                )}
              </div>

              {/* Service Zone Assignment */}
              <ShopZoneSelector
                areas={allowedAreas}
                selectedZoneIds={assignedZoneIds}
                onChange={setAssignedZoneIds}
                shopLocation={application.location}
                compact
              />

              {/* Timeline & Review Note */}
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-gray-50 rounded-2xl p-3.5 border border-gray-100 space-y-1">
                  <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider flex items-center gap-1">
                    <Calendar className="w-3 h-3" /> Submitted
                  </span>
                  <span className="text-xs font-extrabold text-gray-900">
                    {new Date(application.createdAt).toLocaleDateString()}
                  </span>
                  <span className="text-[11px] text-gray-500 block">
                    {new Date(application.createdAt).toLocaleTimeString()}
                  </span>
                </div>
                {application.reviewedAt && (
                  <div className="bg-gray-50 rounded-2xl p-3.5 border border-gray-100 space-y-1">
                    <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider flex items-center gap-1">
                      <Clock className="w-3 h-3" /> Reviewed At
                    </span>
                    <span className="text-xs font-extrabold text-gray-900">
                      {new Date(application.reviewedAt).toLocaleDateString()}
                    </span>
                    <span className="text-[11px] text-gray-500 block">
                      {new Date(application.reviewedAt).toLocaleTimeString()}
                    </span>
                  </div>
                )}
              </div>

              {application.reviewNote && (
                <div className="bg-amber-50 rounded-2xl p-3.5 border border-amber-200">
                  <span className="text-[10px] text-amber-700 font-black uppercase tracking-wider flex items-center gap-1 mb-1">
                    <FileText className="w-3 h-3" /> Review Note
                  </span>
                  <p className="text-xs text-amber-900 font-semibold leading-relaxed">{application.reviewNote}</p>
                </div>
              )}
            </>
          ) : (
            /* ── EDIT MODE ── */
            <div className="space-y-4">
              {/* Status */}
              <div>
                <label className="text-xs font-bold text-gray-700 block mb-1.5">Application Status</label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as StoreApplication['status'])}
                  className="w-full p-3 rounded-2xl border border-gray-200 text-sm font-semibold bg-white focus:border-orange-500 focus:ring-4 focus:ring-orange-500/10 outline-none"
                >
                  <option value="PENDING">PENDING</option>
                  <option value="APPROVED">APPROVED</option>
                  <option value="REJECTED">REJECTED</option>
                  <option value="CANCELED">CANCELED</option>
                </select>
              </div>

              {/* Store Name */}
              <div>
                <label className="text-xs font-bold text-gray-700 block mb-1.5">দোকানের নাম (Store Name) *</label>
                <input type="text" value={storeName} onChange={(e) => setStoreName(e.target.value)}
                  className="w-full p-3 rounded-2xl border border-gray-200 text-sm font-semibold outline-none focus:border-orange-500 focus:ring-4 focus:ring-orange-500/10"
                  placeholder="যেমন: আলম জেনারেল স্টোর" />
              </div>

              {/* Store Type — same dropdown as the store application form */}
              <div>
                <label className="text-xs font-bold text-gray-700 block mb-1.5">দোকানের ধরন (Store Type)</label>
                <select
                  value={storeType}
                  onChange={(e) => setStoreType(e.target.value)}
                  className="w-full p-3 rounded-2xl border border-gray-200 text-sm font-semibold bg-white outline-none focus:border-orange-500 focus:ring-4 focus:ring-orange-500/10"
                >
                  {storeTypes.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>

              {/* Store Profile Photo Upload / Edit */}
              <div className="space-y-1.5 pt-2 border-t border-gray-100">
                <label className="text-xs font-bold text-gray-700 block">
                  দোকানের প্রোফাইল ছবি (Store Profile Photo)
                </label>
                <div className="flex items-center space-x-3.5">
                  <div className="w-20 h-20 rounded-2xl bg-gray-50 border-2 border-dashed border-gray-200 overflow-hidden shrink-0 flex items-center justify-center relative group">
                    {photoUrl ? (
                      <img
                        src={photoUrl}
                        alt="Store preview"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <ImageIcon className="w-8 h-8 text-gray-300" />
                    )}
                    {photoUrl && (
                      <button
                        type="button"
                        onClick={() => setPhotoUrl('')}
                        className="absolute inset-0 bg-black/40 text-white opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  <div className="space-y-1.5 flex-1">
                    <input
                      ref={photoFileInputRef}
                      type="file"
                      accept="image/*"
                      onChange={handlePhotoUpload}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => photoFileInputRef.current?.click()}
                      className="px-3.5 py-2 rounded-xl bg-orange-50 hover:bg-orange-100 active:scale-95 text-orange-700 border border-orange-200 font-bold text-xs flex items-center space-x-1.5 transition-all cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>{photoUrl ? 'ছবি পরিবর্তন করুন' : 'ছবি আপলোড করুন'}</span>
                    </button>
                    <p className="text-[10px] text-gray-400 leading-tight">
                      ডিভাইস থেকে দোকানের যেকোনো ছবি নির্বাচন করুন।
                    </p>
                  </div>
                </div>
              </div>

              {/* Owner Info */}
              <div className="space-y-2 pt-2 border-t border-gray-100">
                <label className="text-xs font-bold text-gray-600 block">মালিকের তথ্য (Owner Info) *</label>
                <input type="text" value={ownerName} onChange={(e) => setOwnerName(e.target.value)}
                  className="w-full p-3 rounded-2xl border border-gray-200 text-sm font-semibold outline-none focus:border-orange-500 focus:ring-4 focus:ring-orange-500/10"
                  placeholder="মালিকের পুরো নাম" />
                <input type="tel" value={ownerWhatsapp} onChange={(e) => setOwnerWhatsapp(e.target.value)}
                  className="w-full p-3 rounded-2xl border border-gray-200 text-sm font-semibold outline-none focus:border-orange-500 focus:ring-4 focus:ring-orange-500/10"
                  placeholder="মালিকের হোয়াটসঅ্যাপ নম্বর (01XXXXXXXXX)" />
              </div>

              {/* Manager Info */}
              <div className="space-y-2 pt-2 border-t border-gray-100">
                <label className="text-xs font-bold text-gray-600 block">ম্যানেজারের তথ্য (Manager Info)</label>
                <input type="text" value={managerName} onChange={(e) => setManagerName(e.target.value)}
                  className="w-full p-3 rounded-2xl border border-gray-200 text-sm font-semibold outline-none focus:border-orange-500 focus:ring-4 focus:ring-orange-500/10"
                  placeholder="ম্যানেজারের পুরো নাম" />
                <input type="tel" value={managerWhatsapp} onChange={(e) => setManagerWhatsapp(e.target.value)}
                  className="w-full p-3 rounded-2xl border border-gray-200 text-sm font-semibold outline-none focus:border-orange-500 focus:ring-4 focus:ring-orange-500/10"
                  placeholder="ম্যানেজারের হোয়াটসঅ্যাপ নম্বর (01XXXXXXXXX)" />
              </div>

              {/* Commission */}
              <div className="pt-2 border-t border-gray-100">
                <label className="text-xs font-bold text-gray-700 block mb-1.5">প্রতি অর্ডারে কমিশন % *</label>
                <div className="relative">
                  <input type="number" value={commissionPercent} onChange={(e) => setCommissionPercent(e.target.value)}
                    min={0} max={100} step={0.5}
                    className="w-full p-3 pr-10 rounded-2xl border border-gray-200 text-sm font-semibold outline-none focus:border-orange-500 focus:ring-4 focus:ring-orange-500/10"
                    placeholder="যেমন: ৫" />
                  <span className="absolute right-4 top-3.5 text-sm font-black text-gray-400">%</span>
                </div>
              </div>

              {/* Store Description */}
              <div className="pt-2 border-t border-gray-100">
                <label className="text-xs font-bold text-gray-700 block mb-1.5">দোকানে কী কী পণ্য/সেবা পাওয়া যায়?</label>
                <textarea value={storeDescription} onChange={(e) => setStoreDescription(e.target.value)} rows={3}
                  className="w-full p-3 rounded-2xl border border-gray-200 text-sm font-semibold outline-none focus:border-orange-500 focus:ring-4 focus:ring-orange-500/10 resize-none"
                  placeholder="যেমন: চাল, ডাল, তেল, শ্যাম্পু, সাবান, টুথপেস্ট, বিভিন্ন গৃহস্থালী পণ্য..." />
              </div>

              {/* Banking & Disbursement Accounts */}
              <div className="p-4 rounded-2xl bg-orange-50/50 border border-orange-200/80 space-y-3 pt-2">
                <label className="text-xs font-black text-orange-800 block flex items-center gap-1.5">
                  <CreditCard className="w-4 h-4" />
                  Banking & Payout Accounts (পেমেন্ট একাউন্ট)
                </label>

                {/* bKash */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 bg-white p-3 rounded-xl border border-gray-200/80">
                  <div className="sm:col-span-2">
                    <label className="text-[10px] font-extrabold text-pink-700 block mb-1">bKash Number</label>
                    <input
                      type="tel"
                      value={bkashNumber}
                      onChange={(e) => setBkashNumber(e.target.value)}
                      placeholder="01XXXXXXXXX"
                      maxLength={11}
                      className="w-full p-2.5 rounded-xl border border-gray-200 text-xs font-bold focus:border-pink-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-extrabold text-gray-500 block mb-1">bKash Type</label>
                    <select
                      value={bkashType}
                      onChange={(e) => setBkashType(e.target.value as 'Personal' | 'Merchant')}
                      className="w-full p-2.5 rounded-xl border border-gray-200 text-xs font-bold bg-white focus:border-pink-500 focus:outline-none"
                    >
                      <option value="Personal">Personal</option>
                      <option value="Merchant">Merchant</option>
                    </select>
                  </div>
                </div>

                {/* Nagad */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 bg-white p-3 rounded-xl border border-gray-200/80">
                  <div className="sm:col-span-2">
                    <label className="text-[10px] font-extrabold text-orange-700 block mb-1">Nagad Number</label>
                    <input
                      type="tel"
                      value={nagadNumber}
                      onChange={(e) => setNagadNumber(e.target.value)}
                      placeholder="01XXXXXXXXX"
                      maxLength={11}
                      className="w-full p-2.5 rounded-xl border border-gray-200 text-xs font-bold focus:border-orange-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-extrabold text-gray-500 block mb-1">Nagad Type</label>
                    <select
                      value={nagadType}
                      onChange={(e) => setNagadType(e.target.value as 'Personal' | 'Merchant')}
                      className="w-full p-2.5 rounded-xl border border-gray-200 text-xs font-bold bg-white focus:border-orange-500 focus:outline-none"
                    >
                      <option value="Personal">Personal</option>
                      <option value="Merchant">Merchant</option>
                    </select>
                  </div>
                </div>

                {/* Bank Account */}
                <div className="bg-white p-3 rounded-xl border border-gray-200/80 space-y-2">
                  <label className="text-[10px] font-extrabold text-blue-900 block flex items-center gap-1">
                    <Building2 className="w-3 h-3 text-blue-600" /> Bank Transfer
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={bankName}
                      onChange={(e) => setBankName(e.target.value)}
                      placeholder="Bank Name (যেমন: City Bank)"
                      className="w-full p-2 rounded-xl border border-gray-200 text-xs font-semibold focus:border-blue-500 focus:outline-none"
                    />
                    <input
                      type="text"
                      value={bankAccountName}
                      onChange={(e) => setBankAccountName(e.target.value)}
                      placeholder="A/C Holder Name"
                      className="w-full p-2 rounded-xl border border-gray-200 text-xs font-semibold focus:border-blue-500 focus:outline-none"
                    />
                    <input
                      type="text"
                      value={bankAccountNumber}
                      onChange={(e) => setBankAccountNumber(e.target.value)}
                      placeholder="A/C Number"
                      className="w-full p-2 rounded-xl border border-gray-200 text-xs font-bold focus:border-blue-500 focus:outline-none"
                    />
                    <input
                      type="text"
                      value={bankBranch}
                      onChange={(e) => setBankBranch(e.target.value)}
                      placeholder="Branch Name"
                      className="w-full p-2 rounded-xl border border-gray-200 text-xs font-semibold focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* Location — address + coordinates */}
              <div className="space-y-2 pt-2 border-t border-gray-100">
                <label className="text-xs font-bold text-gray-600 block">দোকানের অবস্থান (Location)</label>
                <input type="text" value={locationAddress} onChange={(e) => setLocationAddress(e.target.value)}
                  className="w-full p-3 rounded-2xl border border-gray-200 text-sm font-semibold outline-none focus:border-orange-500 focus:ring-4 focus:ring-orange-500/10"
                  placeholder="দোকানের সম্পূর্ণ ঠিকানা" />
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] font-bold text-gray-500 block mb-1">Latitude</label>
                    <input type="number" value={locationLat} onChange={(e) => setLocationLat(e.target.value)}
                      step="0.00001"
                      className="w-full p-2.5 rounded-xl border border-gray-200 text-xs font-mono outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/10"
                      placeholder="e.g. 23.81030" />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-gray-500 block mb-1">Longitude</label>
                    <input type="number" value={locationLng} onChange={(e) => setLocationLng(e.target.value)}
                      step="0.00001"
                      className="w-full p-2.5 rounded-xl border border-gray-200 text-xs font-mono outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/10"
                      placeholder="e.g. 90.41250" />
                  </div>
                </div>
              </div>

              {/* Service Zone Assignment */}
              <ShopZoneSelector
                areas={allowedAreas}
                selectedZoneIds={assignedZoneIds}
                onChange={setAssignedZoneIds}
                shopLocation={{
                  lat: locationLat ? parseFloat(locationLat) : application.location?.lat,
                  lng: locationLng ? parseFloat(locationLng) : application.location?.lng,
                }}
                compact
              />

              {/* Review Note — admin only */}
              <div className="pt-2 border-t border-gray-100">
                <label className="text-xs font-bold text-gray-700 block mb-1.5">Review Note (Admin Internal)</label>
                <textarea value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} rows={2}
                  className="w-full p-3 rounded-2xl border border-gray-200 text-sm font-semibold outline-none focus:border-orange-500 focus:ring-4 focus:ring-orange-500/10 resize-none"
                  placeholder="Internal admin note about this application..." />
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="shrink-0 p-4 bg-gray-50 border-t border-gray-100">
          {mode === 'VIEW' ? (
            <div className="flex flex-wrap items-center gap-2">
              {application.status === 'PENDING' && (
                <>
                  <button type="button" onClick={handleApprove}
                    className="flex-1 min-w-[100px] py-2.5 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs shadow-sm transition-all flex items-center justify-center gap-1.5">
                    <CheckCircle className="w-4 h-4" />
                    Approve
                  </button>
                  <button type="button" onClick={handleReject}
                    className="flex-1 min-w-[100px] py-2.5 px-4 rounded-2xl bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 font-extrabold text-xs transition-all flex items-center justify-center gap-1.5">
                    <XCircle className="w-4 h-4" />
                    Reject
                  </button>
                </>
              )}
              {application.status === 'APPROVED' && (
                <button type="button" onClick={handleReject}
                  className="flex-1 min-w-[100px] py-2.5 px-4 rounded-2xl bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 font-extrabold text-xs transition-all flex items-center justify-center gap-1.5">
                  <XCircle className="w-4 h-4" />
                  Revoke Approval
                </button>
              )}
              <button type="button" onClick={() => setMode('EDIT')}
                className="py-2.5 px-4 rounded-2xl bg-purple-900 hover:bg-purple-950 text-white font-extrabold text-xs shadow-sm transition-all flex items-center gap-1.5">
                <Edit className="w-4 h-4" />
                Edit
              </button>
              <button type="button" onClick={handleBlock}
                className="py-2.5 px-4 rounded-2xl bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 font-extrabold text-xs transition-all flex items-center gap-1.5">
                <Ban className="w-4 h-4" />
                Block
              </button>
              <button type="button" onClick={handleDelete}
                className="py-2.5 px-4 rounded-2xl bg-red-600 hover:bg-red-700 text-white font-extrabold text-xs shadow-sm transition-all flex items-center gap-1.5">
                <Trash2 className="w-4 h-4" />
                Delete
              </button>
              <button type="button" onClick={onClose}
                className="py-2.5 px-4 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 active:scale-95 font-extrabold text-xs transition-all">
                Close
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button type="button" onClick={handleSaveEdit} disabled={saving}
                className="flex-1 py-3 px-4 rounded-2xl bg-orange-600 hover:bg-orange-700 disabled:bg-orange-400 text-white font-extrabold text-xs shadow-md transition-all flex items-center justify-center gap-1.5">
                <Save className="w-4 h-4" />
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
              <button type="button" onClick={() => setMode('VIEW')}
                className="py-3 px-4 rounded-2xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 active:scale-95 font-extrabold text-xs transition-all">
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
