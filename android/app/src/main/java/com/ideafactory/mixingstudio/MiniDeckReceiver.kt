package com.ideafactory.mixingstudio

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.widget.RemoteViews
import android.widget.Toast
import java.lang.ref.WeakReference

/** Bound to the active partial tab only. Chrome fills in the current page or link. */
class MiniDeckReceiver : BroadcastReceiver() {
    companion object {
        private const val EXTRA = "android.support.customtabs.extra."
        private const val MENU = "android.support.customtabs.customaction."
        private const val LINK = "androidx.browser.customtabs.customcontentaction."
        private const val CTX_URL = "androidx.browser.customtabs.extra.CONTEXT_LINK_URL"
        private var owner = WeakReference<MainActivity>(null)
        private val requests = mutableListOf<PendingIntent>()

        fun release(activity: MainActivity) {
            if (owner.get() !== activity) return
            owner.clear()
            requests.forEach { it.cancel() }
            requests.clear()
        }

        fun attach(activity: MainActivity, tab: Intent) {
            release(activity)
            owner = WeakReference(activity)
            fun action(side: String, code: Int): PendingIntent {
                val intent = Intent(activity, MiniDeckReceiver::class.java).setAction(side)
                val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
                return PendingIntent.getBroadcast(activity,code,intent,
                    PendingIntent.FLAG_CANCEL_CURRENT or mutable).also { requests.add(it) }
            }
            val views = RemoteViews(activity.packageName,R.layout.mini_deck_actions)
            tab.putExtra(EXTRA+"EXTRA_REMOTEVIEWS",views)
            tab.putExtra(EXTRA+"EXTRA_REMOTEVIEWS_VIEW_IDS",intArrayOf(R.id.miniLoadA,R.id.miniLoadB))
            tab.putExtra(EXTRA+"EXTRA_REMOTEVIEWS_PENDINGINTENT",action("bar",7300))

            val menus = arrayListOf<Bundle>()
            val links = arrayListOf<Bundle>()
            for ((i,side) in listOf("A","B").withIndex()) {
                val label = "$side 덱으로 로드"
                menus.add(Bundle().apply {
                    putString(MENU+"MENU_ITEM_TITLE",label)
                    putParcelable(MENU+"PENDING_INTENT",action(side,7301+i))
                })
                // Link context actions are optional on older Chrome builds.
                links.add(Bundle().apply {
                    putInt(LINK+"ID",i+1)
                    putString(LINK+"LABEL",label)
                    putInt(LINK+"TARGET_TYPE",2)
                    putParcelable(LINK+"PENDING_INTENT",action("link$side",7303+i))
                })
            }
            tab.putParcelableArrayListExtra(EXTRA+"MENU_ITEMS",menus)
            tab.putParcelableArrayListExtra("androidx.browser.customtabs.extra.CUSTOM_CONTENT_ACTIONS",links)
        }

        private fun videoId(uri: Uri?): String? {
            if (uri == null || uri.scheme != "https" || uri.userInfo != null) return null
            val path = uri.pathSegments
            val raw = when(uri.host?.lowercase()) {
                "youtu.be" -> path.firstOrNull()
                "youtube.com","www.youtube.com","m.youtube.com","music.youtube.com" -> when(path.firstOrNull()) {
                    "watch" -> uri.getQueryParameter("v")
                    "shorts","live","embed" -> path.getOrNull(1)
                    else -> null
                }
                else -> null
            }
            return raw?.takeIf { it.matches(Regex("[a-zA-Z0-9_-]{11}")) }
        }
    }

    @Suppress("DEPRECATION")
    override fun onReceive(context: Context, intent: Intent) {
        val host = owner.get() ?: return
        val side = when(intent.action) {
            "bar" -> when(intent.getIntExtra(EXTRA+"EXTRA_REMOTEVIEWS_CLICKED_ID",0)) {
                R.id.miniLoadA -> "A"
                R.id.miniLoadB -> "B"
                else -> return
            }
            "A","linkA" -> "A"
            "B","linkB" -> "B"
            else -> return
        }
        val target = runCatching {
            if (intent.action?.startsWith("link")==true)
                intent.extras?.get(CTX_URL)?.toString()?.let { Uri.parse(it) }
            else intent.data
        }.getOrNull()
        val id = runCatching { videoId(target) }.getOrNull()
        if (id == null) {
            Toast.makeText(context,"영상 페이지에서 로드해 주세요. 목록에서는 영상 링크를 길게 눌러 보세요.",Toast.LENGTH_SHORT).show()
            return
        }
        host.loadFromMiniTab(side,id,target?.getQueryParameter("list").orEmpty())
    }
}
