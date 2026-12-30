"use client";

import { useEffect, useState, useRef, useMemo, useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import FilesHeader from "@/components/FilesHeader";
import FileFilterBar, { type FileGroup } from "@/components/FileFilterBar";
import TagFilter from "@/components/TagFilter";
import FileTableRow from "@/components/FileTableRow";
import styles from "./page.module.css";

interface IndexedFile {
  id: string;
  filePath: string;
  chunkCount: number;
  lastIndexed: string;
  status: string;
  needsReindexing?: boolean;
  fileMissing?: boolean;
  source: string;
  tags?: string[];
}

function fileGroup(file: IndexedFile): FileGroup {
  if (file.source === "uploaded") return "uploaded";
  if (file.source === "user_note") return "notes";
  // synced/local/empty source all count as "synced"
  return "synced";
}

const ALL_VISIBLE: Record<FileGroup, boolean> = {
  synced: true,
  uploaded: true,
  notes: true,
};

// Fetch all files in large pages. The server caps `limit` at 500, so use that
// to minimize the number of round-trips, and don't sleep between pages.
async function fetchAllFiles(): Promise<IndexedFile[]> {
  const allFiles: IndexedFile[] = [];
  let offset = 0;
  const chunkSize = 500;
  let hasMore = true;

  while (hasMore) {
    const res = await fetch(`/api/files?offset=${offset}&limit=${chunkSize}`);
    if (!res.ok) break;
    const chunk = await res.json();
    if (chunk.length > 0) {
      allFiles.push(...chunk);
      offset += chunk.length;
      hasMore = chunk.length === chunkSize;
    } else {
      hasMore = false;
    }
  }

  return allFiles;
}

export default function FilesPage() {
  const queryClient = useQueryClient();
  const [isScanning, setIsScanning] = useState(false);

  const [visible, setVisible] =
    useState<Record<FileGroup, boolean>>(ALL_VISIBLE);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [taggedFilter, setTaggedFilter] = useState<"all" | "tagged" | "untagged">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortColumn, setSortColumn] = useState<
    "source" | "fileName" | "chunkCount" | "status" | "lastIndexed"
  >("lastIndexed");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");

  const tableParentRef = useRef<HTMLDivElement>(null);

  // Use TanStack Query for data fetching and caching. Inherit the global
  // defaults from providers.tsx (staleTime 5m, refetchOnMount false, IndexedDB
  // persistence) so navigating back to this page shows the cached list
  // instantly instead of re-running the full fetch every time.
  const { data: files = [], isLoading, isRefetching } = useQuery({
    queryKey: ['files'],
    queryFn: fetchAllFiles,
  });

  // Save scroll position when navigating away
  useEffect(() => {
    const saveScroll = () => {
      if (tableParentRef.current) {
        sessionStorage.setItem('files-scroll', tableParentRef.current.scrollTop.toString());
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        saveScroll();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('beforeunload', saveScroll);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('beforeunload', saveScroll);
      saveScroll();
    };
  }, []);

  // Restore scroll position after data loads
  useEffect(() => {
    if (!isLoading && files.length > 0) {
      const savedScroll = sessionStorage.getItem('files-scroll');
      if (savedScroll && tableParentRef.current) {
        setTimeout(() => {
          if (tableParentRef.current) {
            tableParentRef.current.scrollTop = parseInt(savedScroll);
          }
        }, 50);
      }
    }
  }, [isLoading, files.length]);


  const handleSort = useCallback((
    column: "source" | "fileName" | "chunkCount" | "status" | "lastIndexed",
  ) => {
    if (sortColumn === column) {
      // Toggle direction if same column
      setSortDirection(sortDirection === "asc" ? "desc" : "asc");
    } else {
      // Default to ascending for new column
      setSortColumn(column);
      setSortDirection("asc");
    }
  }, [sortColumn, sortDirection]);

  const handleReindex = useCallback(async (filePath: string) => {
    setIsScanning(true);
    try {
      const res = await fetch("/api/files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePath }),
      });
      if (res.ok) {
        // Invalidate query cache to refetch
        await queryClient.invalidateQueries({ queryKey: ['files'] });
      }
    } catch (error) {
      console.error("Error re-indexing file:", error);
    } finally {
      setIsScanning(false);
    }
  }, [queryClient]);

  const handleDelete = useCallback(async (filePath: string) => {
    if (filePath.includes("/File Uploads/")) {
      // Old uploads are moved into the document library by Manage library →
      // "Migrate old uploads"; deleting here would destroy the original first.
      alert(
        "Old uploads are moved into the document library instead of deleted here. Use Documents → Manage → Migrate old uploads, then delete it from the library if you don't want it.",
      );
      return;
    }

    if (
      !confirm(
        "Are you sure you want to remove this file from the index? The file on disk will NOT be deleted.",
      )
    )
      return;

    try {
      const res = await fetch(
        `/api/files?path=${encodeURIComponent(filePath)}`,
        {
          method: "DELETE",
        },
      );
      if (res.ok) {
        // Invalidate query cache to refetch
        await queryClient.invalidateQueries({ queryKey: ['files'] });
      }
    } catch (error) {
      console.error("Error deleting file:", error);
    }
  }, [queryClient]);

  // Filter + sort the full list. This is O(n log n) over every file, so it must
  // only run when the inputs actually change — not on every render (e.g. every
  // keystroke re-rendering the page).
  const filteredFiles = useMemo(() => {
    return files
      .filter((file) => {
        if (!visible[fileGroup(file)]) return false;

        // Apply tagged/untagged filter
        if (taggedFilter === "tagged" && (!file.tags || file.tags.length === 0)) {
          return false;
        }
        if (taggedFilter === "untagged" && file.tags && file.tags.length > 0) {
          return false;
        }

        // Apply tag filter (if specific tags selected, file must have at least one)
        if (selectedTags.length > 0) {
          const fileTags = file.tags || [];
          const hasMatchingTag = selectedTags.some((selectedTag) =>
            fileTags.includes(selectedTag),
          );
          if (!hasMatchingTag) return false;
        }

        // Apply search filter
        if (
          searchQuery &&
          !file.filePath.toLowerCase().includes(searchQuery.toLowerCase())
        ) {
          return false;
        }

        return true;
      })
      .sort((a, b) => {
        let aValue: string | number;
        let bValue: string | number;

        switch (sortColumn) {
          case "source":
            aValue = a.source || "";
            bValue = b.source || "";
            break;
          case "fileName": {
            // Extract filename from path for sorting
            const getFileName = (file: IndexedFile) => {
              const pathParts = file.filePath.split("/");
              return pathParts[pathParts.length - 1].toLowerCase();
            };
            aValue = getFileName(a);
            bValue = getFileName(b);
            break;
          }
          case "chunkCount":
            aValue = a.chunkCount;
            bValue = b.chunkCount;
            break;
          case "status":
            aValue = a.status;
            bValue = b.status;
            break;
          case "lastIndexed":
            aValue = new Date(a.lastIndexed).getTime();
            bValue = new Date(b.lastIndexed).getTime();
            break;
          default:
            return 0;
        }

        if (aValue < bValue) return sortDirection === "asc" ? -1 : 1;
        if (aValue > bValue) return sortDirection === "asc" ? 1 : -1;
        return 0;
      });
  }, [
    files,
    visible,
    selectedTags,
    taggedFilter,
    searchQuery,
    sortColumn,
    sortDirection,
  ]);

  // Per-group counts based on the current search; memoized on (files, search)
  // so they aren't recounted on every render.
  const counts = useMemo(() => {
    const query = searchQuery.toLowerCase();
    const c: Record<FileGroup, number> = { synced: 0, uploaded: 0, notes: 0 };
    for (const f of files) {
      if (query && !f.filePath.toLowerCase().includes(query)) continue;
      c[fileGroup(f)]++;
    }
    return c;
  }, [files, searchQuery]);

  // Clicking a group while all are shown shows only that group; turning off
  // the last visible group shows everything again.
  const handleToggleGroup = useCallback((group: FileGroup) => {
    setVisible((prev) => {
      const groups = Object.keys(prev) as FileGroup[];
      if (groups.every((g) => prev[g])) {
        return { synced: false, uploaded: false, notes: false, [group]: true };
      }
      if (groups.every((g) => prev[g] === (g === group))) {
        return ALL_VISIBLE;
      }
      return { ...prev, [group]: !prev[group] };
    });
  }, []);

  // Virtualize the table body so only the rows near the viewport are mounted.
  // Row heights vary (tags, missing badges), so measure them
  // dynamically with an estimate to seed the initial layout.
  const rowVirtualizer = useVirtualizer({
    count: filteredFiles.length,
    getScrollElement: () => tableParentRef.current,
    estimateSize: () => 73,
    overscan: 10,
  });

  const virtualRows = rowVirtualizer.getVirtualItems();
  const totalSize = rowVirtualizer.getTotalSize();
  const paddingTop = virtualRows.length > 0 ? virtualRows[0].start : 0;
  const paddingBottom =
    virtualRows.length > 0
      ? totalSize - virtualRows[virtualRows.length - 1].end
      : 0;

  return (
    <div className={styles.container}>
      <FilesHeader
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
      />


      <TagFilter
        selectedTags={selectedTags}
        onTagsChange={setSelectedTags}
        taggedFilter={taggedFilter}
        onTaggedFilterChange={setTaggedFilter}
      />

      <FileFilterBar
        visible={visible}
        counts={counts}
        filteredCount={filteredFiles.length}
        totalCount={files.length}
        onToggle={handleToggleGroup}
      />

      <div ref={tableParentRef} className={styles.tableWrapper}>
        <table className={styles.table}>
          <thead style={{ position: 'sticky', top: 0, backgroundColor: 'var(--background)', zIndex: 1 }}>
            <tr>
              <th
                onClick={() => handleSort("source")}
                className={styles.sortable}
              >
                Source
                {sortColumn === "source" && (
                  <i
                    className={`fas fa-${sortDirection === "asc" ? "arrow-up" : "arrow-down"}`}
                  />
                )}
              </th>
              <th
                onClick={() => handleSort("fileName")}
                className={styles.sortable}
              >
                File Name
                {sortColumn === "fileName" && (
                  <i
                    className={`fas fa-${sortDirection === "asc" ? "arrow-up" : "arrow-down"}`}
                  />
                )}
              </th>
              <th
                onClick={() => handleSort("chunkCount")}
                className={styles.sortable}
              >
                Chunks
                {sortColumn === "chunkCount" && (
                  <i
                    className={`fas fa-${sortDirection === "asc" ? "arrow-up" : "arrow-down"}`}
                  />
                )}
              </th>
              <th
                onClick={() => handleSort("status")}
                className={styles.sortable}
              >
                Status
                {sortColumn === "status" && (
                  <i
                    className={`fas fa-${sortDirection === "asc" ? "arrow-up" : "arrow-down"}`}
                  />
                )}
              </th>
              <th
                onClick={() => handleSort("lastIndexed")}
                className={styles.sortable}
              >
                Last Indexed
                {sortColumn === "lastIndexed" && (
                  <i
                    className={`fas fa-${sortDirection === "asc" ? "arrow-up" : "arrow-down"}`}
                  />
                )}
              </th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={6} className={styles.loading}>
                  Loading files...
                </td>
              </tr>
            ) : filteredFiles.length === 0 ? (
              <tr>
                <td colSpan={6} className={styles.empty}>
                  {files.length === 0
                    ? "No files indexed yet."
                    : "No files match the current filters."}
                </td>
              </tr>
            ) : (
              <>
                {paddingTop > 0 && (
                  <tr aria-hidden>
                    <td
                      colSpan={6}
                      style={{ height: paddingTop, padding: 0, border: "none" }}
                    />
                  </tr>
                )}
                {virtualRows.map((virtualRow) => {
                  const file = filteredFiles[virtualRow.index];
                  return (
                    <FileTableRow
                      key={file.id}
                      data-index={virtualRow.index}
                      ref={rowVirtualizer.measureElement}
                      file={file}
                      isScanning={isScanning}
                      onReindex={handleReindex}
                      onDelete={handleDelete}
                    />
                  );
                })}
                {paddingBottom > 0 && (
                  <tr aria-hidden>
                    <td
                      colSpan={6}
                      style={{ height: paddingBottom, padding: 0, border: "none" }}
                    />
                  </tr>
                )}
              </>
            )}
          </tbody>
        </table>
        {isRefetching && !isLoading && (
          <div className={styles.loadingMore}>
            <i className="fas fa-spinner fa-spin"></i> Updating files in background...
          </div>
        )}
      </div>
    </div>
  );
}
