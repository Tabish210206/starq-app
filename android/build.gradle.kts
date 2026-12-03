import com.android.build.api.variant.LibraryAndroidComponentsExtension

val starqCompileSdk by extra(36)
val starqNdkVersion by extra("27.1.12297006")

allprojects {
    repositories {
        google()
        mavenCentral()
    }
}

val newBuildDir: Directory =
    rootProject.layout.buildDirectory
        .dir("../../build")
        .get()
rootProject.layout.buildDirectory.value(newBuildDir)

subprojects {
    val newSubprojectBuildDir: Directory = newBuildDir.dir(project.name)
    val cmakeStagingDir = rootProject.file(".cxx/$name")
    project.layout.buildDirectory.value(newSubprojectBuildDir)
    pluginManager.withPlugin("com.android.library") {
        extensions.configure<LibraryAndroidComponentsExtension> {
            finalizeDsl { library ->
                // Compile JNI and Flutter plugins with the same installed SDKs as the app.
                library.compileSdk = maxOf(library.compileSdk ?: 0, starqCompileSdk)
                library.ndkVersion = starqNdkVersion
                val cmake = library.externalNativeBuild.cmake
                if (cmake.path != null) {
                    if (cmake.version == null) cmake.version = "3.22.1"
                    cmake.buildStagingDirectory = cmakeStagingDir
                }
            }
        }
    }
}
subprojects {
    project.evaluationDependsOn(":app")
}

fun configureSubproject(p: Project) {
    p.tasks.withType<JavaCompile>().configureEach {
        sourceCompatibility = JavaVersion.VERSION_17.toString()
        targetCompatibility = JavaVersion.VERSION_17.toString()
    }
    p.tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>().configureEach {
        val javaTaskName = name.replace("Kotlin", "JavaWithJavac")
        val javaTask = p.tasks.findByName(javaTaskName) as? JavaCompile
        val target = javaTask?.targetCompatibility ?: "17"
        compilerOptions {
            when (target) {
                "11" -> jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_11)
                "1.8", "8" -> jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_1_8)
                else -> jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
            }
        }
    }
}

subprojects {
    if (project.state.executed) {
        configureSubproject(project)
    } else {
        project.afterEvaluate {
            configureSubproject(project)
        }
    }
}

tasks.register<Delete>("clean") {
    delete(rootProject.layout.buildDirectory)
}
