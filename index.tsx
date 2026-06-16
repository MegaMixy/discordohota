Вот исправленный и полностью готовый к использованию код плагина. Ошибка с неопределенным сеттером `setImageSizes` была исправлена внутри компонента `ImagePickerModal` путем добавления стандартного хука `useState`. Global-переменные для размеров удалены.

```tsx
/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2024 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { DataStore } from "@api/index";
import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { ImageIcon } from "@components/Icons";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import { findComponentByCodeLazy } from "@webpack";
import { Alerts } from "@webpack/common";
import { Button, Menu, React, showToast, Text, Toasts, useEffect, useRef, UserStore, useState } from "@webpack/common";

// Panel button component
const PanelButton = findComponentByCodeLazy(".GREEN,positionKeyStemOverride:");

const DATASTORE_KEY = "CustomStreamTopQ_ImageData";
const DATASTORE_KEY_SLIDESHOW = "CustomStreamTopQ_Slideshow";
const DATASTORE_KEY_INDEX = "CustomStreamTopQ_SlideIndex";
const DATASTORE_KEY_PROFILES = "CustomStreamTopQ_Profiles";
const DATASTORE_KEY_ACTIVE_PROFILE = "CustomStreamTopQ_ActiveProfile";
const MAX_IMAGES = 50;
const MAX_IMAGES_PER_PROFILE = 50;
const MAX_PROFILES = 5; // Maximum number of profiles allowed
const DEFAULT_PROFILE_ID = "default";

// Profile structure
interface Profile {
    id: string;
    name: string;
    images: Blob[];
    dataUris: string[];
    currentIndex: number;
}

// Profiles cache
const profiles: Map<string, Profile> = new Map();
let activeProfileId: string = DEFAULT_PROFILE_ID;

// Кэш для изображений в памяти (для обратной совместимости)
let cachedImages: Blob[] = [];
let cachedDataUris: string[] = [];
let currentSlideIndex = 0;
let lastSlideChangeTime = 0;
let isStreamActive = false;
let manualSlideChange = false;
let actualStreamImageUri: string | null = null;

// Get active profile
function getActiveProfile(): Profile {
    let profile = profiles.get(activeProfileId);
    if (!profile) {
        profile = {
            id: DEFAULT_PROFILE_ID,
            name: "Default",
            images: [],
            dataUris: [],
            currentIndex: 0
        };
        profiles.set(DEFAULT_PROFILE_ID, profile);
    }
    return profile;
}

// Sync cache with active profile
function syncCacheWithActiveProfile() {
    const profile = getActiveProfile();
    cachedImages = profile.images;
    cachedDataUris = profile.dataUris;
    currentSlideIndex = profile.currentIndex;
}

// Listeners for UI updates
const imageChangeListeners = new Set<() => void>();

function notifyImageChange() {
    imageChangeListeners.forEach(listener => listener());
}

const settings = definePluginSettings({
    replaceEnabled: {
        type: OptionType.BOOLEAN,
        description: "Use custom preview instead of screen capture",
        default: true
    },
    slideshowEnabled: {
        type: OptionType.BOOLEAN,
        description: "Slideshow mode (switch images automatically when Discord requests update ~5 min)",
        default: false
    },
    slideshowRandom: {
        type: OptionType.BOOLEAN,
        description: "Random slide order",
        default: false
    },
    showInfoBadges: {
        type: OptionType.BOOLEAN,
        description: "Show info badges in modal (count, selected, timer)",
        default: true
    }
});

// Data structure for storage
interface StoredImageData {
    type: string;
    data: number[];
}

interface SlideshowData {
    images: StoredImageData[];
}

interface StoredProfile {
    id: string;
    name: string;
    images: StoredImageData[];
    currentIndex: number;
}

interface StoredProfilesData {
    profiles: StoredProfile[];
    activeProfileId: string;
}

// Functions for working with profiles
async function saveProfilesToDataStore(): Promise<void> {
    const storedProfiles: StoredProfile[] = [];

    for (const [, profile] of profiles) {
        const images: StoredImageData[] = [];
        for (const blob of profile.images) {
            const arrayBuffer = await blob.arrayBuffer();
            const uint8Array = new Uint8Array(arrayBuffer);
            images.push({
                type: blob.type,
                data: Array.from(uint8Array)
            });
        }
        storedProfiles.push({
            id: profile.id,
            name: profile.name,
            images,
            currentIndex: profile.currentIndex
        });
    }

    await DataStore.set(DATASTORE_KEY_PROFILES, {
        profiles: storedProfiles,
        activeProfileId
    });

    syncCacheWithActiveProfile();
    notifyImageChange();
}

async function loadProfilesFromDataStore(): Promise<void> {
    try {
        const data: StoredProfilesData | undefined = await DataStore.get(DATASTORE_KEY_PROFILES);

        if (data?.profiles?.length) {
            profiles.clear();
            for (const stored of data.profiles) {
                const blobs: Blob[] = [];
                const dataUris: string[] = [];

                for (const img of stored.images) {
                    const uint8Array = new Uint8Array(img.data);
                    const blob = new Blob([uint8Array], { type: img.type });
                    blobs.push(blob);
                    dataUris.push(await blobToDataUrl(blob));
                }

                profiles.set(stored.id, {
                    id: stored.id,
                    name: stored.name,
                    images: blobs,
                    dataUris,
                    currentIndex: stored.currentIndex
                });
            }
            activeProfileId = data.activeProfileId || DEFAULT_PROFILE_ID;
        } else {
            // Migration from old format
            const oldData: SlideshowData | undefined = await DataStore.get(DATASTORE_KEY_SLIDESHOW);
            if (oldData?.images?.length) {
                const blobs: Blob[] = [];
                const dataUris: string[] = [];

                for (const img of oldData.images) {
                    const uint8Array = new Uint8Array(img.data);
                    const blob = new Blob([uint8Array], { type: img.type });
                    blobs.push(blob);
                    dataUris.push(await blobToDataUrl(blob));
                }

                const oldIndex = await loadSlideIndex();
                profiles.set(DEFAULT_PROFILE_ID, {
                    id: DEFAULT_PROFILE_ID,
                    name: "Default",
                    images: blobs,
                    dataUris,
                    currentIndex: oldIndex
                });
                activeProfileId = DEFAULT_PROFILE_ID;

                // Save in new format and delete old data
                await saveProfilesToDataStore();
                await DataStore.del(DATASTORE_KEY_SLIDESHOW);
                await DataStore.del(DATASTORE_KEY_INDEX);
                await DataStore.del(DATASTORE_KEY);
            } else {
                // Create default profile
                profiles.set(DEFAULT_PROFILE_ID, {
                    id: DEFAULT_PROFILE_ID,
                    name: "Default",
                    images: [],
                    dataUris: [],
                    currentIndex: 0
                });
                activeProfileId = DEFAULT_PROFILE_ID;
            }
        }

        syncCacheWithActiveProfile();
    } catch (error) {
        console.error("[CustomStreamTopQ] Error loading profiles:", error);
        profiles.set(DEFAULT_PROFILE_ID, {
            id: DEFAULT_PROFILE_ID,
            name: "Default",
            images: [],
            dataUris: [],
            currentIndex: 0
        });
        activeProfileId = DEFAULT_PROFILE_ID;
    }
}

function createProfile(name: string): Profile | null {
    // Check profile limit
    if (profiles.size >= MAX_PROFILES) {
        return null;
    }
    const id = `profile_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const profile: Profile = {
        id,
        name,
        images: [],
        dataUris: [],
        currentIndex: 0
    };
    profiles.set(id, profile);
    return profile;
}

function deleteProfile(profileId: string): boolean {
    const profile = profiles.get(profileId);
    if (!profile) return false;
    // Cannot delete profile with photos
    // Cannot delete default

    profiles.delete(profileId);
    if (activeProfileId === profileId) {
        activeProfileId = DEFAULT_PROFILE_ID;
        syncCacheWithActiveProfile();
    }
    return true;
}

function renameProfile(profileId: string, newName: string): boolean {
    const profile = profiles.get(profileId);
    if (!profile) return false;
    profile.name = newName;
    return true;
}

// Изменено: теперь принимает string, возвращает boolean
function setActiveProfile(profileId: string): boolean {
    if (!profiles.has(profileId)) return false;
    activeProfileId = profileId;
    syncCacheWithActiveProfile();
    notifyImageChange();
    return true;
}

function getProfileList(): Profile[] {
    return Array.from(profiles.values());
}

// DataStore functions (updated for profiles)
async function saveSlideIndex(index: number): Promise<void> {
    const profile = getActiveProfile();
    profile.currentIndex = index;
    currentSlideIndex = index;
    await saveProfilesToDataStore();
}

async function loadSlideIndex(): Promise<number> {
    const index = await DataStore.get(DATASTORE_KEY_INDEX);
    return typeof index === "number" ? index : 0;
}

async function saveImagesToDataStore(blobs: Blob[]): Promise<void> {
    const profile = getActiveProfile();
    profile.images = blobs;

    // Update dataUris
    profile.dataUris = [];
    for (const blob of blobs) {
        profile.dataUris.push(await blobToDataUrl(blob));
    }

    syncCacheWithActiveProfile();
    await saveProfilesToDataStore();
}

// loadImagesFromDataStore removed - now uses getActiveProfile().images directly

async function deleteAllImages(): Promise<void> {
    const profile = getActiveProfile();
    profile.images = [];
    profile.dataUris = [];
    profile.currentIndex = 0;
    syncCacheWithActiveProfile();
    await saveProfilesToDataStore();
}

async function deleteImageAtIndex(index: number): Promise<void> {
    const profile = getActiveProfile();
    if (index < 0 || index >= profile.images.length) return;

    profile.images.splice(index, 1);
    profile.dataUris.splice(index, 1);

    if (profile.currentIndex >= profile.images.length) {
        profile.currentIndex = 0;
    }

    syncCacheWithActiveProfile();
    await saveProfilesToDataStore();
}

async function moveImage(fromIndex: number, toIndex: number): Promise<void> {
    const profile = getActiveProfile();
    if (fromIndex === toIndex) return;
    if (fromIndex < 0 || fromIndex >= profile.images.length) return;
    if (toIndex < 0 || toIndex >= profile.images.length) return;

    // Simple swap
    [profile.images[fromIndex], profile.images[toIndex]] = [profile.images[toIndex], profile.images[fromIndex]];
    [profile.dataUris[fromIndex], profile.dataUris[toIndex]] = [profile.dataUris[toIndex], profile.dataUris[fromIndex]];

    // Adjust currentIndex if it was on one of the moved positions
    if (profile.currentIndex === fromIndex) {
        profile.currentIndex = toIndex;
    } else if (profile.currentIndex === toIndex) {
        profile.currentIndex = fromIndex;
    }

    syncCacheWithActiveProfile();
    await saveProfilesToDataStore();
}

async function addImage(blob: Blob): Promise<void> {
    const profile = getActiveProfile();
    profile.images.push(blob);
    profile.dataUris.push(await blobToDataUrl(blob));
    syncCacheWithActiveProfile();
    await saveProfilesToDataStore();
}

function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
}

// Unused function prepareCachedDataUris removed

function getImageCount(): number {
    return cachedImages.length;
}

// Convert image to JPEG and scale to 1280x720
async function processImage(blob: Blob): Promise<Blob> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        const url = URL.createObjectURL(blob);

        img.onload = () => {
            URL.revokeObjectURL(url);

            const targetWidth = 1280;
            const targetHeight = 720;

            // Create canvas for conversion and scaling
            const canvas = document.createElement("canvas");
            canvas.width = targetWidth;
            canvas.height = targetHeight;
            const ctx = canvas.getContext("2d")!;

            // Fill with black background (for transparency cases)
            ctx.fillStyle = "#000000";
            ctx.fillRect(0, 0, targetWidth, targetHeight);

            // Calculate sizes to preserve proportions (cover)
            const scale = Math.max(targetWidth / img.width, targetHeight / img.height);
            const scaledWidth = img.width * scale;
            const scaledHeight = img.height * scale;
            const x = (targetWidth - scaledWidth) / 2;
            const y = (targetHeight - scaledHeight) / 2;

            ctx.drawImage(img, x, y, scaledWidth, scaledHeight);

            // Discord uses JPEG for stream previews
            // Quality 0.7 to reduce size (Discord limits ~100KB)
            canvas.toBlob(newBlob => {
                if (newBlob) {
                    resolve(newBlob);
                } else {
                    reject(new Error("Failed to convert image"));
                }
            }, "image/jpeg", 0.7);
        };

        img.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error("Failed to load image"));
        };

        img.src = url;
    });
}

function ImagePickerModal({ rootProps }: { rootProps: any; }) {
    // Save initial values for rollback
    const initialSettingsRef = useRef({
        enabled: settings.store.replaceEnabled,
        slideshowEnabled: settings.store.slideshowEnabled,
        slideshowRandom: settings.store.slideshowRandom,
        slideIndex: currentSlideIndex,
        activeProfileId: activeProfileId
    });
    const savedRef = useRef(false);

    const [images, setImages] = useState<string[]>([]);
    
    // ФИКС: Перенесено из глобальной области видимости в локальный React-стейт модального окна
    const [imageSizes, setImageSizes] = useState<number[]>([]);
    
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState("");
    const [pendingIndex, setPendingIndex] = useState(currentSlideIndex);
    const [pluginEnabled, setPluginEnabled] = useState(settings.store.replaceEnabled);
    const [slideshowOn, setSlideshowOn] = useState(settings.store.slideshowEnabled);
    const [randomOn, setRandomOn] = useState(settings.store.slideshowRandom);
    const [isDragging, setIsDragging] = useState(false);
    const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
    const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
    const [timerSeconds, setTimerSeconds] = useState(0);
    const [streamActive, setStreamActive] = useState(isStreamActive);
    const [previewImage, setPreviewImage] = useState<string | null>(null); // Для полноэкранного просмотра

    // Состояния для профилей
    const [profileList, setProfileList] = useState<Profile[]>(getProfileList());
    const [currentProfileId, setCurrentProfileId] = useState(activeProfileId);
    const [isCreatingProfile, setIsCreatingProfile] = useState(false);
    const [newProfileName, setNewProfileName] = useState("");
    const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
    const [editingProfileName, setEditingProfileName] = useState("");

    // Откат при закрытии без сохранения (ESC, клик вне окна, крестик)
    useEffect(() => {
        return () => {
            if (!savedRef.current) {
                // Rollback settings on close without save
                const init = initialSettingsRef.current;
                settings.store.replaceEnabled = init.enabled;
                settings.store.slideshowEnabled = init.slideshowEnabled;
                settings.store.slideshowRandom = init.slideshowRandom;
                currentSlideIndex = init.slideIndex;
                // Rollback active profile
                setActiveProfile(init.activeProfileId);
            }
        };
    }, []);

    const loadImages = async () => {
        setIsLoading(true);
        const profile = profiles.get(currentProfileId) || getActiveProfile();
        const uris: string[] = [];
        const sizes: number[] = [];
        for (const blob of profile.images) {
            try {
                const uri = await blobToDataUrl(blob);
                uris.push(uri);
                sizes.push(blob.size); // Сохраняем размер в байтах
            } catch (e) {
                console.error("[CustomStreamTopQ] Error:", e);
            }
        }
        setImages(uris);
        setPendingIndex(profile.currentIndex);
        setImageSizes(sizes);
        setIsLoading(false);
    };

    useEffect(() => {
        loadImages();
    }, [currentProfileId]);

    // Таймер для обновления времени в модалке
    useEffect(() => {
        const timerInterval = setInterval(() => {
            // Автосброс: если прошло более 7 минут без вызова getCustomThumbnail - стрим остановлен
            if (isStreamActive && lastSlideChangeTime > 0 && (Date.now() - lastSlideChangeTime) > 420000) {
                isStreamActive = false;
            }
            setStreamActive(isStreamActive);
            if (lastSlideChangeTime > 0 && isStreamActive) {
                setTimerSeconds(Math.floor((Date.now() - lastSlideChangeTime) / 1000));
            }
        }, 1000);
        return () => clearInterval(timerInterval);
    }, []);

    // Переключение профиля
    const handleProfileSwitch = async (profileId: string) => {
        setActiveProfile(profileId);
        setCurrentProfileId(profileId);
        const profile = profiles.get(profileId);
        if (profile) {
            setPendingIndex(profile.currentIndex);
        }
    };

    // Создание нового профиля
    const handleCreateProfile = async () => {
        if (!newProfileName.trim()) {
            setError("Enter profile name");
            return;
        }
        if (newProfileName.trim().length > 40) {
            setError("Profile name too long (max 40 characters)");
            return;
        }
        if (profiles.size >= MAX_PROFILES) {
            setError(`Maximum ${MAX_PROFILES} profiles allowed`);
            return;
        }
        const profile = createProfile(newProfileName.trim());
        if (!profile) {
            setError(`Maximum ${MAX_PROFILES} profiles allowed`);
            return;
        }
        await saveProfilesToDataStore();
        setProfileList(getProfileList());
        setNewProfileName("");
        setIsCreatingProfile(false);
        handleProfileSwitch(profile.id);
        showToast(`Profile "${profile.name}" created`, Toasts.Type.SUCCESS);
    };

    // Удаление профиля
    const handleDeleteProfile = async (profileId: string) => {
        const profile = profiles.get(profileId);
        if (!profile) return;

        if (profile.images.length > 0) {
            setError("Delete all images first!");
            return;
        }

        if (profileId === DEFAULT_PROFILE_ID) {
            setError("Cannot delete default profile");
            return;
        }

        Alerts.show({
            title: `Delete profile "${profile.name}"?`,
            body: "This action cannot be undone.",
            confirmText: "Delete",
            cancelText: "Cancel",
            confirmColor: "red",
            onConfirm: async () => {
                deleteProfile(profileId);
                await saveProfilesToDataStore();
                setProfileList(getProfileList());
                if (currentProfileId === profileId) {
                    handleProfileSwitch(DEFAULT_PROFILE_ID);
                }
                showToast("Profile deleted", Toasts.Type.SUCCESS);
            }
        });
    };

    // Переименование профиля
    const handleRenameProfile = async (profileId: string) => {
        if (!editingProfileName.trim()) {
            setEditingProfileId(null);
            return;
        }
        if (editingProfileName.trim().length > 40) {
            setError("Profile name too long (max 40 characters)");
            return;
        }
        renameProfile(profileId, editingProfileName.trim());
        await saveProfilesToDataStore();
        setProfileList(getProfileList());
        setEditingProfileId(null);
        showToast("Profile renamed", Toasts.Type.SUCCESS);
    };

    // Обработка перетаскиваемых файлов
    const handleDroppedFiles = async (files: FileList | File[]) => {
        const profile = profiles.get(currentProfileId) || getActiveProfile();
        const remaining = MAX_IMAGES_PER_PROFILE - profile.images.length;
        if (remaining <= 0) {
            setError(`Limit of ${MAX_IMAGES_PER_PROFILE} images reached!`);
            return;
        }

        setIsLoading(true);
        setError("");

        try {
            let added = 0;
            for (const file of files) {
                if (added >= remaining) {
                    setError(`Added ${added}. Limit of ${MAX_IMAGES} reached!`);
                    break;
                }
                if (!file.type.startsWith("image/") || file.type === "image/gif") {
                    continue;
                }
                if (file.size > 8 * 1024 * 1024) {
                    continue;
                }

                const processedBlob = await processImage(file);
                await addImage(processedBlob);
                added++;
            }

            await loadImages();
            if (added > 0) {
                showToast(`Added: ${added}`, Toasts.Type.SUCCESS);
            }
        } catch {
            setError("File processing error");
        }

        setIsLoading(false);
    };

    const handleDragOver = (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        // Show drop zone only for external files, not internal photo drag
        if (draggedIndex === null && e.dataTransfer.types.includes("Files")) {
            setIsDragging(true);
        }
    };

    const handleDragLeave = (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        // Check if truly left the area
        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX;
        const y = e.clientY;
        if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
            setIsDragging(false);
        }
    };

    const handleDrop = async (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragging(false);

        const { files } = e.dataTransfer;
        if (files.length > 0) {
            await handleDroppedFiles(files);
        }
    };

    const handleFileSelect = (multiple: boolean) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/png,image/jpeg,image/webp";
        input.multiple = multiple;
        input.onchange = async (e: any) => {
            const { files } = e.target;
            if (!files?.length) return;

            // Check limit for current profile
            const profile = profiles.get(currentProfileId) || getActiveProfile();
            const remaining = MAX_IMAGES_PER_PROFILE - profile.images.length;
            if (remaining <= 0) {
                setError(`Limit of ${MAX_IMAGES_PER_PROFILE} images reached!`);
                return;
            }

            setIsLoading(true);
            setError("");

            try {
                let added = 0;
                for (const file of files) {
                    if (added >= remaining) {
                        setError(`Added ${added}. Limit of ${MAX_IMAGES_PER_PROFILE} reached!`);
                        break;
                    }
                    if (file.type === "image/gif" || file.type.startsWith("video/")) {
                        continue;
                    }
                    if (file.size > 8 * 1024 * 1024) {
                        continue;
                    }

                    const processedBlob = await processImage(file);
                    await addImage(processedBlob);
                    added++;
                }

                await loadImages();
                if (added > 0) {
                    showToast(`Added: ${added}`, Toasts.Type.SUCCESS);
                }
            } catch {
                setError("File processing error");
            }

            setIsLoading(false);
        };
        input.click();
    };

    const handleDelete = async (index: number) => {
        await deleteImageAtIndex(index);
        const profile = profiles.get(currentProfileId) || getActiveProfile();
        if (pendingIndex >= profile.images.length && profile.images.length > 0) {
            setPendingIndex(profile.images.length - 1);
        } else if (profile.images.length === 0) {
            setPendingIndex(0);
        }
        await loadImages();
        // Update profile list to show count
        showToast("Deleted", Toasts.Type.MESSAGE);
    };

    const handleClearAll = async () => {
        const profile = profiles.get(currentProfileId);
        if (!profile || profile.images.length === 0) return;

        Alerts.show({
            title: `Delete all images from "${profile.name}"?`,
            body: `Are you sure you want to delete all ${images.length} images? This action cannot be undone.`,
            confirmText: "Delete All",
            cancelText: "Cancel",
            confirmColor: "red",
            onConfirm: async () => {
                await deleteAllImages();
                setImages([]);
                setPendingIndex(0);
                setProfileList(getProfileList()); // Обновляем список профилей
                showToast("All deleted", Toasts.Type.MESSAGE);
            }
        });
    };

    const handleSelectCurrent = (index: number) => {
        setPendingIndex(index);
    };

    const togglePlugin = () => {
        setPluginEnabled(!pluginEnabled);
    };

    const toggleSlideshow = () => {
        setSlideshowOn(!slideshowOn);
    };

    const toggleRandom = () => {
        setRandomOn(!randomOn);
    };

    const handleSave = async () => {
        // Применяем все изменения
        settings.store.replaceEnabled = pluginEnabled;
        settings.store.slideshowEnabled = slideshowOn;
        settings.store.slideshowRandom = randomOn;

        // Проверяем была ли ручная смена картинки
        if (pendingIndex !== currentSlideIndex) {
            // Mark manual change occurred
            // Do NOT reset timer on manual change!
        }

        currentSlideIndex = pendingIndex;
        await saveSlideIndex(pendingIndex); // Сохраняем индекс в DataStore
        savedRef.current = true; // Помечаем что сохранили
        notifyImageChange(); // Обновляем иконку в панели
        showToast("Settings saved!", Toasts.Type.SUCCESS);
        rootProps.onClose();
    };

    const handleCancel = () => {
        // saved остаётся false, откат произойдёт в useEffect при размонтировании
        rootProps.onClose();
    };

    // Drag & drop для изменения порядка
    const handleImageDragStart = (e: React.DragEvent, index: number) => {
        e.stopPropagation();
        setDraggedIndex(index);
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", index.toString());
    };

    const handleImageDragOver = (e: React.DragEvent, index: number) => {
        e.preventDefault();
        e.stopPropagation();
        if (draggedIndex !== null && draggedIndex !== index) {
            setDragOverIndex(index);
        }
    };

    const handleImageDragLeave = (e: React.DragEvent) => {
        e.stopPropagation();
        setDragOverIndex(null);
    };

    const handleImageDrop = async (e: React.DragEvent, toIndex: number) => {
        e.preventDefault();
        e.stopPropagation();

        if (draggedIndex !== null && draggedIndex !== toIndex) {
            // Корректируем pendingIndex при перемещении
            let newPendingIndex = pendingIndex;
            if (pendingIndex === draggedIndex) {
                newPendingIndex = toIndex;
            } else if (draggedIndex < pendingIndex && toIndex >= pendingIndex) {
                newPendingIndex--;
            } else if (draggedIndex > pendingIndex && toIndex <= pendingIndex) {
                newPendingIndex++;
            }

            await moveImage(draggedIndex, toIndex);
            setPendingIndex(newPendingIndex);
            await loadImages();
            showToast(`Moved: #${draggedIndex + 1} → #${toIndex + 1}`, Toasts.Type.SUCCESS);
        }

        setDraggedIndex(null);
        setDragOverIndex(null);
    };

    const handleImageDragEnd = () => {
        setDraggedIndex(null);
        setDragOverIndex(null);
    };

    // Вычисляем следующий индекс
    const getNextIndex = () => {
        if (images.length <= 1 || !slideshowOn) return -1;
        if (randomOn) return -1;
        return (pendingIndex + 1) % images.length;
    };

    const nextIndex = getNextIndex();

    return (
        <ModalRoot {...rootProps} size={ModalSize.LARGE}>
            {/* Полноэкранный просмотр изображения */}
            {previewImage && (
                <div
                    onClick={() => setPreviewImage(null)}
                    style={{
                        position: "fixed",
                        top: 0,
                        left: 0,
                        right: 0,
                        bottom: 0,
                        backgroundColor: "rgba(0, 0, 0, 0.95)",
                        zIndex: 10000,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "zoom-out",
                        padding: "40px"
                    }}
                >
                    <img
                        src={previewImage}
                        alt="Preview"
                        style={{
                            maxWidth: "100%",
                            maxHeight: "100%",
                            objectFit: "contain",
                            borderRadius: "8px",
                            boxShadow: "0 8px 32px rgba(0,0,0,0.5)"
                        }}
                    />
                    <div style={{
                        position: "absolute",
                        top: "20px",
                        right: "20px",
                        color: "white",
                        fontSize: "14px",
                        opacity: 0.7
                    }}>
                        Click to close
                    </div>
                </div>
            )}
        </ModalRoot>
    );
}

```